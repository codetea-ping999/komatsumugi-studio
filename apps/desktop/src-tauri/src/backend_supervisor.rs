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

/// Variables assigned in a Studio checkout's root `.env`, in file order.
///
/// Nothing in the Python code calls `load_dotenv()`: `scripts/run_api_dev.sh`
/// applies the file with `set -a; source .env` and the backend then reads
/// plain `os.getenv`, and `start-backend.cmd` (bootstrap.ps1) does the same
/// with a `for /f` loop. A backend this supervisor spawns must see the same
/// values, or `DB_PATH`, `OUTPUT_DIR`, `MODELS_ROOT` and friends silently
/// fall back to their defaults and an existing setup looks like it lost its
/// projects and models.
///
/// Supported syntax is the subset the setup scripts write: `KEY=value`, an
/// optional leading `export `, surrounding single or double quotes, a
/// trailing ` # comment` on unquoted values, `#` comment lines and a UTF-8
/// byte-order mark. There is no `$VAR` expansion. Keys must look like shell
/// identifiers; anything else is skipped.
fn dotenv_assignments(contents: &str) -> Vec<(String, String)> {
    let mut vars = Vec::new();
    for raw in contents.trim_start_matches('\u{feff}').lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let line = trimmed
            .strip_prefix("export ")
            .map(str::trim_start)
            .unwrap_or(trimmed);
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let mut chars = key.chars();
        let valid_key = chars
            .next()
            .is_some_and(|c| c == '_' || c.is_ascii_alphabetic())
            && chars.all(|c| c == '_' || c.is_ascii_alphanumeric());
        if !valid_key {
            continue;
        }
        let value = value.trim();
        let value = if let Some(inner) = value
            .strip_prefix('"')
            .and_then(|rest| rest.strip_suffix('"'))
            .or_else(|| {
                value
                    .strip_prefix('\'')
                    .and_then(|rest| rest.strip_suffix('\''))
            }) {
            inner
        } else {
            value
                .split_once(" #")
                .map(|(head, _)| head)
                .unwrap_or(value)
                .trim()
        };
        vars.push((key.to_string(), value.to_string()));
    }
    vars
}

/// A missing root .env may use defaults, but an existing unreadable file
/// (including invalid UTF-8 or a dangling symlink) must not silently select
/// a different database, output directory or model root.
fn read_root_dotenv(root: &Path) -> std::io::Result<Option<String>> {
    use std::io::ErrorKind;

    let path = root.join(".env");
    match std::fs::read_to_string(&path) {
        Ok(contents) => Ok(Some(contents)),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            match std::fs::symlink_metadata(&path) {
                Err(metadata_error) if metadata_error.kind() == ErrorKind::NotFound => Ok(None),
                _ => Err(error),
            }
        }
        Err(error) => Err(error),
    }
}

fn backend_command(python: &Path, root: &Path, port: u16) -> std::io::Result<Command> {
    let mut cmd = Command::new(python);
    // The root .env first; the supervisor's loopback endpoint is authoritative
    // both for Uvicorn's CLI and for the API's own environment-based Host check.
    if let Some(contents) = read_root_dotenv(root)? {
        cmd.envs(dotenv_assignments(&contents));
    }
    cmd.current_dir(root)
        .arg("-m")
        .arg("uvicorn")
        .arg("apps.api.main:app")
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .env("API_HOST", "127.0.0.1")
        .env("API_PORT", port.to_string())
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    // A dedicated process group lets `request_graceful_stop` target only
    // this child (and its descendants) with CTRL_BREAK_EVENT on Windows,
    // never the desktop shell itself.
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
    Ok(cmd)
}

fn spawn_backend(python: &Path, root: &Path, port: u16) -> std::io::Result<Child> {
    backend_command(python, root, port)?.spawn()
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
    fn dotenv_assignments_follow_the_setup_scripts_syntax() {
        let contents = "\u{feff}# comment\n\
                        API_PORT=8123\n\
                        export DB_PATH='/data/studio db.sqlite'\n\
                        OUTPUT_DIR=\"C:\\Studio\\outputs\"\n\
                        MODELS_ROOT=/models # where weights live\n\
                        EMPTY=\n\
                        not a key=1\n\
                        1BAD=x\n\
                        no_equals_sign\n\
                        API_PORT=8124\n";
        assert_eq!(
            super::dotenv_assignments(contents),
            vec![
                ("API_PORT".to_string(), "8123".to_string()),
                ("DB_PATH".to_string(), "/data/studio db.sqlite".to_string()),
                ("OUTPUT_DIR".to_string(), "C:\\Studio\\outputs".to_string()),
                ("MODELS_ROOT".to_string(), "/models".to_string()),
                ("EMPTY".to_string(), String::new()),
                ("API_PORT".to_string(), "8124".to_string()),
            ]
        );
    }

    #[test]
    fn backend_command_preserves_paths_and_pins_loopback_environment() {
        let root = scratch("dotenv-command");
        fs::write(
            root.join(".env"),
            "\u{feff}DB_PATH='data/作品 DB.sqlite'\n\
             OUTPUT_DIR=\"outputs/作品\"\n\
             MODELS_ROOT=models/custom\n\
             API_HOST=unserved.invalid\nAPI_PORT=9000\n\
             API_ALLOWED_HOSTS=explicit.invalid\nPYTHONUTF8=0\n",
        )
        .unwrap();
        let cmd = super::backend_command(PathBuf::from("fake-python").as_path(), &root, 8199)
            .unwrap();
        let env = |key: &str| {
            cmd.get_envs()
                .find_map(|(name, value)| {
                    if name == std::ffi::OsStr::new(key) {
                        value
                    } else {
                        None
                    }
                })
                .map(|value| value.to_string_lossy().into_owned())
        };
        assert_eq!(env("DB_PATH").as_deref(), Some("data/作品 DB.sqlite"));
        assert_eq!(env("OUTPUT_DIR").as_deref(), Some("outputs/作品"));
        assert_eq!(env("MODELS_ROOT").as_deref(), Some("models/custom"));
        assert_eq!(env("API_HOST").as_deref(), Some("127.0.0.1"));
        assert_eq!(env("API_PORT").as_deref(), Some("8199"));
        assert_eq!(env("API_ALLOWED_HOSTS").as_deref(), Some("explicit.invalid"));
        assert_eq!(env("PYTHONUTF8").as_deref(), Some("1"));
        assert_eq!(cmd.get_current_dir(), Some(root.as_path()));
        let args: Vec<_> = cmd.get_args().map(|arg| arg.to_str().unwrap()).collect();
        assert_eq!(
            args,
            vec!["-m", "uvicorn", "apps.api.main:app", "--host", "127.0.0.1", "--port", "8199"]
        );
    }

    #[test]
    fn missing_root_dotenv_can_use_defaults() {
        let root = scratch("dotenv-missing");
        assert_eq!(super::read_root_dotenv(&root).unwrap(), None);
        assert!(super::backend_command(PathBuf::from("fake-python").as_path(), &root, 8199).is_ok());
    }

    #[test]
    fn existing_root_dotenv_read_failure_refuses_backend_command() {
        let invalid_utf8 = scratch("dotenv-invalid-utf8");
        fs::write(invalid_utf8.join(".env"), [0xff]).unwrap();
        assert!(super::backend_command(
            PathBuf::from("fake-python").as_path(),
            &invalid_utf8,
            8199
        )
        .is_err());

        // A directory is a portable read-failure fixture; chmod tests can pass
        // unexpectedly when CI runs with elevated filesystem privileges.
        let directory = scratch("dotenv-directory");
        fs::create_dir(directory.join(".env")).unwrap();
        assert!(super::backend_command(PathBuf::from("fake-python").as_path(), &directory, 8199)
            .is_err());
    }

    #[cfg(unix)]
    #[test]
    fn dangling_root_dotenv_symlink_is_not_treated_as_missing() {
        let root = scratch("dotenv-dangling");
        std::os::unix::fs::symlink(root.join("missing-target"), root.join(".env")).unwrap();
        assert!(super::backend_command(PathBuf::from("fake-python").as_path(), &root, 8199)
            .is_err());
    }

    /// The spawned backend must see the root `.env`, the way
    /// `run_api_dev.sh` and `start-backend.cmd` start it, while the
    /// supervisor's own loopback host/port and PYTHONUTF8 still win.
    #[cfg(unix)]
    #[test]
    fn spawned_backend_receives_the_root_dotenv() {
        use std::os::unix::fs::PermissionsExt;

        let root = scratch("spawn-dotenv");
        fs::write(
            root.join(".env"),
            "DB_PATH=/custom/studio.sqlite\nAPI_HOST=unserved.invalid\nAPI_PORT=9000\nPYTHONUTF8=0\n",
        )
        .unwrap();
        let out = root.join("seen.txt");
        let fake_python = root.join("fake-python");
        fs::write(
            &fake_python,
            format!(
                "#!/bin/sh\nprintf '%s|%s|%s|%s|%s\\n' \"$DB_PATH\" \"$API_HOST\" \"$API_PORT\" \"$PYTHONUTF8\" \"$*\" > \"{}\"\n",
                out.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&fake_python, fs::Permissions::from_mode(0o755)).unwrap();

        // A script written moments ago can briefly be "text file busy" while
        // another test thread forks with its write handle still inherited.
        let mut child = (0..20)
            .find_map(|_| match super::spawn_backend(&fake_python, &root, 8199) {
                Ok(child) => Some(child),
                Err(err) if err.kind() == std::io::ErrorKind::ExecutableFileBusy => {
                    std::thread::sleep(Duration::from_millis(50));
                    None
                }
                Err(err) => panic!("spawn fake python: {err}"),
            })
            .expect("spawn fake python");
        assert!(child.wait().unwrap().success());

        let seen = fs::read_to_string(&out).unwrap();
        assert_eq!(
            seen.trim(),
            "/custom/studio.sqlite|127.0.0.1|8199|1|-m uvicorn apps.api.main:app --host 127.0.0.1 --port 8199"
        );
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
