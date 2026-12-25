//! Backend supervisor: launches a local FastAPI/uvicorn backend when the
//! desktop shell's resolved backend endpoint is an unreachable loopback
//! address, and terminates it (graceful signal, then a bounded forced-kill
//! fallback) when the application exits.
//!
//! ADR note (`docs/desktop/architecture-decision.md`, "5. Backend
//! supervisor" and the "Amendment: Backend supervisor (v1)" section): the
//! Desktop Shell v0.1 hard invariant ("this process must never spawn
//! Python/FastAPI workers") is intentionally relaxed, but *only* inside this
//! single, explicitly reviewed module —
//! `apps/desktop/scripts/check_no_backend_spawn.py` allowlists this file, by
//! name, for the process/spawn/python/uvicorn/fastapi probes and continues
//! to forbid them everywhere else in `src-tauri/src`. The cuda/torch/
//! model-load probes stay banned here too: this module only ever launches an
//! *external* process; it must never itself touch CUDA or a model runtime.
//!
//! v1 scope, deliberately narrow:
//! - only a loopback endpoint (`127.0.0.1`/`localhost`/`::1`) is ever
//!   spawned for — a `STUDIO_BACKEND_URL` pointing elsewhere names an
//!   externally managed backend and is left alone;
//! - "is it already running" is a bare TCP-connect probe, not an HTTP
//!   `/health` call, so this module needs no HTTP client dependency; the
//!   Studio UI's own `/health` polling is the authoritative readiness check;
//! - graceful shutdown asks first and kills only after a bounded wait:
//!   `CTRL_BREAK_EVENT` on Windows (uvicorn's Windows signal handling treats
//!   it like `SIGBREAK`/graceful stop) and `SIGTERM` on macOS/Linux (uvicorn's
//!   graceful-shutdown signal), so a job that is writing its output gets the
//!   grace period to finish before the forced kill.

use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// How long a freshly spawned backend gets to start accepting connections
/// before we give up waiting (the Studio UI's own request retries take over
/// after this; the process is left running either way).
const SPAWN_READY_TIMEOUT: Duration = Duration::from_secs(20);
const SPAWN_POLL_INTERVAL: Duration = Duration::from_millis(200);
/// How long a graceful-shutdown request gets before a forced kill.
const SHUTDOWN_GRACE_PERIOD: Duration = Duration::from_secs(5);

enum State {
    /// Nothing spawned yet (still probing, or nothing was needed).
    NotSpawned,
    /// A backend child process this supervisor owns.
    Running(Child),
    /// `shutdown()` already ran (or raced ahead of a spawn). A spawn
    /// observing this state must immediately kill what it just started
    /// instead of recording it, so a late `ensure_running` can never outlive
    /// app exit.
    Stopped,
}

/// Managed, `Send + Sync` handle to the (at most one) backend process this
/// desktop shell has spawned.
pub struct BackendSupervisor(Mutex<State>);

impl Default for BackendSupervisor {
    fn default() -> Self {
        Self(Mutex::new(State::NotSpawned))
    }
}

impl BackendSupervisor {
    /// If `endpoint` is a loopback address with nothing listening yet, find
    /// a Studio checkout and its venv interpreter and spawn
    /// `python -m uvicorn apps.api.main:app` against it. No-ops (logging why)
    /// when the endpoint is non-loopback, something is already listening, or
    /// no checkout/interpreter can be found — in every case the shell stays
    /// usable and the UI's own backend health/error UX takes over.
    pub fn ensure_running(&self, endpoint: &str, studio_root: Option<PathBuf>) {
        let Some((host, port)) = loopback_host_port(endpoint) else {
            return;
        };
        if is_listening(&host, port, Duration::from_millis(300)) {
            return;
        }
        let Some(root) = studio_root else {
            eprintln!(
                "desktop: backend not reachable at {endpoint} and no Studio checkout root was \
                 found to spawn one from; start it manually \
                 (see docs/desktop/desktop-shell-runbook.md)"
            );
            return;
        };
        let Some(python) = venv_python(&root) else {
            eprintln!(
                "desktop: backend not reachable at {endpoint} and no venv interpreter was found \
                 under {}; start it manually",
                root.display()
            );
            return;
        };
        match spawn_backend(&python, &root, port) {
            Ok(mut child) => {
                let mut state = self.0.lock().unwrap();
                if matches!(*state, State::Stopped) {
                    // shutdown() already ran while we were spawning/probing.
                    let _ = child.kill();
                    let _ = child.wait();
                    return;
                }
                *state = State::Running(child);
                drop(state);
                if !wait_until_listening(&host, port, SPAWN_READY_TIMEOUT) {
                    eprintln!(
                        "desktop: spawned backend did not become reachable at {endpoint} within \
                         {SPAWN_READY_TIMEOUT:?}; it may still be starting"
                    );
                }
            }
            Err(err) => {
                eprintln!("desktop: failed to spawn backend ({}): {err}", python.display());
            }
        }
    }

    /// Terminate the supervised backend, if this supervisor spawned one:
    /// request a graceful stop, then forcibly terminate after
    /// `SHUTDOWN_GRACE_PERIOD`. A no-op when no child was spawned (nothing to
    /// do for an externally managed backend). Idempotent, and safe to call
    /// concurrently with a still-in-flight `ensure_running`.
    pub fn shutdown(&self) {
        let previous = std::mem::replace(&mut *self.0.lock().unwrap(), State::Stopped);
        let State::Running(mut child) = previous else {
            return;
        };
        request_graceful_stop(&child);
        let deadline = Instant::now() + SHUTDOWN_GRACE_PERIOD;
        loop {
            match child.try_wait() {
                Ok(Some(_status)) => return,
                Ok(None) if Instant::now() >= deadline => break,
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(test)]
    fn running(child: Child) -> Self {
        Self(Mutex::new(State::Running(child)))
    }

    #[cfg(test)]
    fn is_running(&self) -> bool {
        matches!(*self.0.lock().unwrap(), State::Running(_))
    }
}

/// True when `endpoint` (e.g. `http://127.0.0.1:8123`) names a loopback
/// host; returns its `(host, port)` so callers never spawn against a remote
/// or otherwise externally managed backend.
fn loopback_host_port(endpoint: &str) -> Option<(String, u16)> {
    let without_scheme = endpoint
        .strip_prefix("http://")
        .or_else(|| endpoint.strip_prefix("https://"))?;
    let authority = without_scheme.split('/').next().unwrap_or(without_scheme);
    let (host, port_str) = authority.rsplit_once(':')?;
    let port: u16 = port_str.parse().ok()?;
    is_loopback_host(host).then(|| (host.to_string(), port))
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

/// The venv interpreter `scripts/run_api_dev.sh` would use, if present.
fn venv_python(root: &Path) -> Option<PathBuf> {
    #[cfg(windows)]
    let candidate = root.join("venv").join("Scripts").join("python.exe");
    #[cfg(not(windows))]
    let candidate = root.join("venv").join("bin").join("python");
    candidate.is_file().then_some(candidate)
}

fn spawn_backend(python: &Path, root: &Path, port: u16) -> std::io::Result<Child> {
    let mut cmd = Command::new(python);
    cmd.current_dir(root)
        .arg("-m")
        .arg("uvicorn")
        .arg("apps.api.main:app")
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    // A dedicated process group lets `request_graceful_stop` target only
    // this child (and its descendants) with CTRL_BREAK_EVENT on Windows,
    // never the desktop shell itself.
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
    cmd.spawn()
}

#[cfg(windows)]
fn request_graceful_stop(child: &Child) {
    use windows_sys::Win32::System::Console::{GenerateConsoleCtrlEvent, CTRL_BREAK_EVENT};
    // Safety: `GenerateConsoleCtrlEvent` only signals the process group
    // identified by `child.id()` (equal to the group id because the child
    // was spawned with `CREATE_NEW_PROCESS_GROUP`); no pointers are passed.
    unsafe {
        GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, child.id());
    }
}

#[cfg(unix)]
fn request_graceful_stop(child: &Child) {
    let Ok(pid) = libc::pid_t::try_from(child.id()) else {
        return;
    };
    // Safety: `kill` takes plain integers and only signals the child this
    // supervisor spawned and still owns (it has not been waited on, so the
    // pid cannot have been reused). A failure (already exited) is harmless:
    // `shutdown()` falls back to the bounded force-kill either way.
    unsafe {
        libc::kill(pid, libc::SIGTERM);
    }
}

#[cfg(not(any(windows, unix)))]
fn request_graceful_stop(_child: &Child) {
    // No graceful signal on this platform; `shutdown()` force-kills after
    // the grace period, which still leaves no orphaned process.
}

fn socket_addr(host: &str, port: u16) -> Option<SocketAddr> {
    (host, port).to_socket_addrs().ok()?.next()
}

fn is_listening(host: &str, port: u16, timeout: Duration) -> bool {
    match socket_addr(host, port) {
        Some(addr) => TcpStream::connect_timeout(&addr, timeout).is_ok(),
        None => false,
    }
}

fn wait_until_listening(host: &str, port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if is_listening(host, port, SPAWN_POLL_INTERVAL) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(SPAWN_POLL_INTERVAL);
    }
}

#[cfg(test)]
mod tests {
    use super::{is_listening, loopback_host_port, venv_python, wait_until_listening, BackendSupervisor};
    use std::fs;
    use std::net::TcpListener;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::time::Duration;

    fn scratch(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!("cas-desktop-supervisor-test-{nanos}-{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn loopback_host_port_accepts_http_and_https_loopback() {
        assert_eq!(
            loopback_host_port("http://127.0.0.1:8123"),
            Some(("127.0.0.1".to_string(), 8123))
        );
        assert_eq!(
            loopback_host_port("https://localhost:9000/"),
            Some(("localhost".to_string(), 9000))
        );
    }

    #[test]
    fn loopback_host_port_rejects_remote_and_malformed() {
        assert_eq!(loopback_host_port("http://10.0.0.5:9999"), None);
        assert_eq!(loopback_host_port("ftp://127.0.0.1:21"), None);
        assert_eq!(loopback_host_port("http://127.0.0.1"), None);
        assert_eq!(loopback_host_port("not a url"), None);
    }

    #[test]
    fn is_listening_reflects_a_bound_port_and_an_unbound_one() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(is_listening("127.0.0.1", port, Duration::from_millis(500)));
        drop(listener);
        // Give the OS a moment to actually release the port before asserting
        // absence, to keep this test from flaking under load.
        std::thread::sleep(Duration::from_millis(50));
        assert!(!is_listening("127.0.0.1", port, Duration::from_millis(200)));
    }

    #[test]
    fn wait_until_listening_returns_once_a_listener_binds() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(wait_until_listening(
            "127.0.0.1",
            port,
            Duration::from_secs(2)
        ));
    }

    #[test]
    fn wait_until_listening_times_out_on_a_dead_port() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        std::thread::sleep(Duration::from_millis(50));
        assert!(!wait_until_listening(
            "127.0.0.1",
            port,
            Duration::from_millis(300)
        ));
    }

    #[test]
    fn venv_python_requires_the_interpreter_to_actually_exist() {
        let root = scratch("no-venv");
        assert_eq!(venv_python(&root), None);

        #[cfg(windows)]
        let rel = ["venv", "Scripts", "python.exe"];
        #[cfg(not(windows))]
        let rel = ["venv", "bin", "python"];

        let mut path = root.clone();
        for part in &rel[..rel.len() - 1] {
            path.push(part);
        }
        fs::create_dir_all(&path).unwrap();
        path.push(rel[rel.len() - 1]);
        fs::write(&path, "").unwrap();
        assert_eq!(venv_python(&root), Some(path));
    }

    /// A long-lived, dependency-free dummy process standing in for uvicorn,
    /// so `shutdown()` can be exercised against a real child without
    /// actually spawning Python.
    fn spawn_dummy_long_lived() -> std::process::Child {
        #[cfg(windows)]
        {
            Command::new("cmd")
                .args(["/C", "ping -n 30 127.0.0.1 >NUL"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn dummy process")
        }
        #[cfg(not(windows))]
        {
            Command::new("sleep")
                .arg("30")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn dummy process")
        }
    }

    #[test]
    fn shutdown_terminates_a_running_child_and_leaves_no_zombie() {
        let child = spawn_dummy_long_lived();
        let pid = child.id();
        let supervisor = BackendSupervisor::running(child);
        assert!(supervisor.is_running());

        supervisor.shutdown();

        assert!(!supervisor.is_running());
        // The dummy process must actually be gone, not merely forgotten.
        assert!(
            !process_is_alive(pid),
            "expected pid {pid} to have exited after shutdown()"
        );
    }

    /// On macOS/Linux, `shutdown()` must ask with SIGTERM first: a child that
    /// exits cleanly on SIGTERM is gone well before the forced-kill deadline.
    #[cfg(unix)]
    #[test]
    fn shutdown_sends_sigterm_first_on_unix() {
        use super::SHUTDOWN_GRACE_PERIOD;
        use std::time::Instant;

        let marker = std::env::temp_dir().join(format!(
            "cas-desktop-sigterm-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let script = format!(
            "trap 'touch \"{}\"; exit 0' TERM; while :; do sleep 0.05; done",
            marker.display()
        );
        let child = Command::new("sh")
            .args(["-c", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn trap script");
        // Let the shell install its trap before signalling it.
        std::thread::sleep(Duration::from_millis(300));
        let supervisor = BackendSupervisor::running(child);

        let started = Instant::now();
        supervisor.shutdown();
        let elapsed = started.elapsed();

        assert!(
            elapsed < SHUTDOWN_GRACE_PERIOD,
            "shutdown took {elapsed:?}, so the child was force-killed instead of stopping on SIGTERM"
        );
        assert!(marker.exists(), "the child never saw SIGTERM");
        let _ = fs::remove_file(&marker);
    }

    #[test]
    fn shutdown_is_a_no_op_when_nothing_was_spawned() {
        BackendSupervisor::default().shutdown();
        BackendSupervisor::default().shutdown(); // idempotent
    }

    fn process_is_alive(pid: u32) -> bool {
        #[cfg(windows)]
        {
            let output = Command::new("tasklist")
                .args(["/FI", &format!("PID eq {pid}"), "/NH"])
                .output()
                .expect("run tasklist");
            String::from_utf8_lossy(&output.stdout).contains(&pid.to_string())
        }
        #[cfg(not(windows))]
        {
            Command::new("kill")
                .args(["-0", &pid.to_string()])
                .status()
                .map(|status| status.success())
                .unwrap_or(false)
        }
    }
}
