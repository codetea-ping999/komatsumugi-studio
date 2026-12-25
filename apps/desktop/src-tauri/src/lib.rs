//! Creative AI Studio desktop shell.
//!
//! This Rust process is a thin resident shell. It owns only desktop concerns:
//! system tray, global shortcut, single-instance focus, autostart
//! configuration, Studio window lifecycle, and backend process supervision.
//!
//! Hard invariant: this process must never initialize CUDA or load AI model
//! runtimes, and may spawn a Python/FastAPI backend process only from the
//! single, explicitly reviewed `backend_supervisor` module — nowhere else.
//! See `docs/desktop/architecture-decision.md` ("Amendment: Backend
//! supervisor") and `apps/desktop/scripts/check_no_backend_spawn.py`, which
//! enforces both halves of this statically.

pub mod backend_supervisor;
pub mod shortcuts;
pub mod tray;
pub mod windows;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use backend_supervisor::BackendSupervisor;
use serde::{Deserialize, Serialize};
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Label of the single Studio WebView window.
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Loopback endpoint used when no runtime configuration is present.
const FALLBACK_BACKEND_ENDPOINT: &str = "http://127.0.0.1:8000";

/// File, inside the app config dir, that keeps the backend URL saved from the
/// Studio UI (`~/Library/Application Support/com.creativeaistudio.desktop/backend.json`
/// on macOS). It survives app restarts and updates of the bundle.
pub const BACKEND_SETTINGS_FILE: &str = "backend.json";

/// Environment variable naming the Studio checkout whose root `.env` the
/// desktop shell should read (the same file `scripts/run_api_dev.sh` sources).
pub const STUDIO_ROOT_ENV: &str = "CREATIVE_AI_STUDIO_ROOT";

/// True when `dir` looks like a Creative AI Studio checkout (the directory
/// `scripts/run_api_dev.sh` runs from).
fn is_studio_root(dir: &Path) -> bool {
    dir.join("scripts").join("run_api_dev.sh").is_file() && dir.join("apps").join("api").is_dir()
}

/// Resolve the checkout and its port configuration together. For an installed
/// app the config file may name a checkout without copying its API_PORT.
/// Prefer that checkout's .env over a stale app-config port; retain the legacy
/// app-config port when the named checkout has no .env.
fn locate_backend_config(
    studio_root_env: Option<String>,
    current_exe: Option<PathBuf>,
    app_config_dir: Option<PathBuf>,
    debug_build_root: Option<PathBuf>,
) -> (Option<PathBuf>, Option<PathBuf>) {
    let config = app_config_dir.map(|dir| dir.join(".env"));
    let config_contents = config
        .as_deref()
        .and_then(|path| std::fs::read_to_string(path).ok());
    let root = locate_studio_root(
        studio_root_env.clone(),
        current_exe,
        config_contents.as_deref(),
        debug_build_root,
    );

    // An explicit non-empty root remains authoritative for endpoint lookup,
    // even when it is not a valid checkout (in which case no child is spawned).
    if let Some(explicit) = studio_root_env.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return (root, Some(PathBuf::from(explicit).join(".env")));
    }
    let root_env = root.as_ref().map(|dir| dir.join(".env"));
    // Do not select a stale config port just because an existing checkout
    // file cannot be read. Only actual absence permits the legacy fallback.
    let dotenv = root_env
        .filter(|path| {
            !matches!(
                std::fs::symlink_metadata(path),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound
            )
        })
        .or_else(|| config.filter(|path| path.is_file()));
    (root, dotenv)
}

#[cfg(test)]
fn locate_dotenv(
    studio_root_env: Option<String>,
    current_exe: Option<PathBuf>,
    app_config_dir: Option<PathBuf>,
    debug_build_root: Option<PathBuf>,
) -> Option<PathBuf> {
    locate_backend_config(studio_root_env, current_exe, app_config_dir, debug_build_root).1
}

/// Locate the Studio checkout root itself (not just its `.env`), for the
/// backend supervisor to spawn `python -m uvicorn ...` from. Unlike
/// the dotenv lookup, the app config directory itself is never a candidate:
/// it only ever holds a `.env` file for an installed app, never the actual
/// checkout (`apps/api`, `venv`) the supervisor needs to run against. That
/// `.env` may, however, *name* the checkout with a `CREATIVE_AI_STUDIO_ROOT=`
/// line.
///
/// Precedence:
///
/// 1. an explicit `CREATIVE_AI_STUDIO_ROOT` in the process environment;
/// 2. the nearest ancestor of the running executable that is a checkout;
/// 3. a `CREATIVE_AI_STUDIO_ROOT=` line in `<app config dir>/.env` — the only
///    route for an installed macOS `.app`, because an app opened from Finder
///    or the Dock never sees variables exported in `~/.zshrc`, and on
///    Windows it also covers a shell started before the setup wrote the
///    user environment variable;
/// 4. debug builds only: the build-time checkout.
///
/// Every candidate must really look like a checkout.
fn locate_studio_root(
    studio_root_env: Option<String>,
    current_exe: Option<PathBuf>,
    app_config_dotenv: Option<&str>,
    debug_build_root: Option<PathBuf>,
) -> Option<PathBuf> {
    let checkout = |value: &str| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return None;
        }
        let path = PathBuf::from(trimmed);
        (path.is_absolute() && is_studio_root(&path)).then_some(path)
    };
    if let Some(value) = studio_root_env.as_deref().filter(|value| !value.trim().is_empty()) {
        return checkout(value);
    }
    let exe_root = current_exe.and_then(|exe| {
        exe.ancestors()
            .skip(1)
            .find(|dir| is_studio_root(dir))
            .map(Path::to_path_buf)
    });
    if exe_root.is_some() {
        return exe_root;
    }
    if let Some(value) =
        app_config_dotenv.and_then(|contents| dotenv_value(contents, STUDIO_ROOT_ENV))
    {
        return checkout(&value);
    }
    debug_build_root.filter(|root| is_studio_root(root))
}

/// The value of the last `KEY=value` assignment in a dotenv file, using the
/// same subset of syntax as [`dotenv_api_port`] (optional leading `export `,
/// surrounding quotes, a trailing ` # comment` on unquoted values). `None`
/// when the key is absent or its value is empty.
fn dotenv_value(contents: &str, key: &str) -> Option<String> {
    let mut last: Option<&str> = None;
    // `Set-Content -Encoding UTF8` in Windows PowerShell 5.1 (bootstrap.ps1)
    // writes a byte-order mark, which would otherwise glue itself to the
    // first key.
    for raw in contents.trim_start_matches('\u{feff}').lines() {
        let trimmed = raw.trim();
        let line = trimmed
            .strip_prefix("export ")
            .map(str::trim_start)
            .unwrap_or(trimmed);
        let Some((name, value)) = line.split_once('=') else {
            continue;
        };
        if name.trim() == key {
            last = Some(value);
        }
    }
    let value = last?.trim();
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
    (!value.is_empty()).then(|| value.to_string())
}

/// Build-time checkout root, offered as a candidate only in debug builds so a
/// release bundle never reads the build machine's checkout.
fn debug_build_root() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)
            .map(Path::to_path_buf)
    } else {
        None
    }
}

/// What the root `.env` says about `API_PORT`, mirroring how
/// `scripts/run_api_dev.sh` consumes it (`set -a; source .env`).
#[derive(Debug, PartialEq, Eq)]
enum DotenvPort {
    /// No `API_PORT` assignment: the inherited environment decides.
    Unset,
    /// `API_PORT=` (empty): the backend falls back to `${API_PORT:-8000}`.
    Empty,
    /// A valid, non-zero port.
    Port(u16),
    /// A value the backend could not bind; ignored here.
    Invalid,
}

/// Extract the effective `API_PORT` from the subset of dotenv syntax the
/// development scripts use (`API_PORT=NNNN`, optional leading `export `,
/// surrounding quotes, trailing ` # comment` on unquoted values). Like a
/// shell `source`, the **last** assignment wins. Comment and unrelated lines
/// are ignored.
fn dotenv_api_port(contents: &str) -> DotenvPort {
    let mut last: Option<&str> = None;
    // `Set-Content -Encoding UTF8` in Windows PowerShell 5.1 (bootstrap.ps1)
    // writes a byte-order mark, which would otherwise glue itself to the
    // first key.
    for raw in contents.trim_start_matches('\u{feff}').lines() {
        let trimmed = raw.trim();
        let line = trimmed
            .strip_prefix("export ")
            .map(str::trim_start)
            .unwrap_or(trimmed);
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if key != "API_PORT" {
            continue;
        }
        last = Some(value);
    }
    let Some(value) = last else {
        return DotenvPort::Unset;
    };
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
        // Unquoted: a shell treats ` #...` as a comment.
        value
            .split_once(" #")
            .map(|(head, _)| head)
            .unwrap_or(value)
            .trim()
    };
    if value.is_empty() {
        return DotenvPort::Empty;
    }
    match value.parse::<u16>() {
        Ok(port) if port != 0 => DotenvPort::Port(port),
        _ => DotenvPort::Invalid,
    }
}

/// Build a loopback endpoint from a port string, or `None` when it is not a
/// valid service port (invalid values fall through to the next precedence
/// level).
fn port_loopback_endpoint(port_value: Option<String>) -> Option<String> {
    port_value
        .and_then(|value| value.trim().parse::<u16>().ok())
        .filter(|port| *port != 0)
        .map(|port| format!("http://127.0.0.1:{port}"))
}

/// Where the resolved backend endpoint came from, so the UI can say why it
/// is connecting where it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum EndpointSource {
    /// `STUDIO_BACKEND_URL` in the launch environment.
    EnvUrl,
    /// The URL saved from the Studio UI (`backend.json`).
    Saved,
    /// `API_PORT` in the root `.env`.
    Dotenv,
    /// `API_PORT` in the launch environment.
    EnvPort,
    /// Nothing configured: the loopback default.
    Default,
}

/// Resolve the backend endpoint from Tauri-managed runtime configuration.
///
/// The desktop bundle must not depend solely on build-time `VITE_API_BASE_URL`
/// (ADR ¶3). The port precedence matches `scripts/run_api_dev.sh`, which
/// sources the root `.env` with `set -a` *after* inheriting the environment,
/// so `.env` overrides an exported `API_PORT`:
///
/// 1. `STUDIO_BACKEND_URL` — explicit full-URL override for the desktop shell;
/// 2. the URL saved from the Studio UI (`backend.json` in the app config dir);
/// 3. `API_PORT` from the root `.env` (last assignment wins; an empty value
///    means the backend's own default 8000);
/// 4. `API_PORT` from the launch environment;
/// 5. loopback default `http://127.0.0.1:8000`.
///
/// This only decides where to connect. The shell never starts a backend.
fn resolve_backend_endpoint(
    studio_backend_url: Option<String>,
    saved_url: Option<String>,
    api_port_env: Option<String>,
    dotenv_contents: Option<&str>,
) -> (String, EndpointSource) {
    if let Some(value) = studio_backend_url {
        let trimmed = value.trim().to_string();
        if !trimmed.is_empty() {
            return (trimmed, EndpointSource::EnvUrl);
        }
    }
    if let Some(saved) = saved_url {
        return (saved, EndpointSource::Saved);
    }
    match dotenv_contents.map_or(DotenvPort::Unset, dotenv_api_port) {
        DotenvPort::Port(port) => {
            return (format!("http://127.0.0.1:{port}"), EndpointSource::Dotenv)
        }
        DotenvPort::Empty => {
            return (
                FALLBACK_BACKEND_ENDPOINT.to_string(),
                EndpointSource::Dotenv,
            )
        }
        DotenvPort::Unset | DotenvPort::Invalid => {}
    }
    if let Some(endpoint) = port_loopback_endpoint(api_port_env) {
        return (endpoint, EndpointSource::EnvPort);
    }
    (
        FALLBACK_BACKEND_ENDPOINT.to_string(),
        EndpointSource::Default,
    )
}

/// Validate a backend URL typed into the Studio UI and reduce it to its
/// origin (`scheme://host[:port]`, no trailing slash).
///
/// Accepted: `http`/`https` (assumed when no scheme is typed) with a host, an optional port, and nothing after
/// the origin but an optional `/`. Rejected: other schemes, credentials,
/// paths, query strings, and fragments — the Studio client appends API paths
/// to this value, so anything beyond the origin would break every request.
/// Non-loopback hosts are allowed (for example a Studio machine on a private
/// network); the UI warns about them via [`is_loopback_origin`].
fn normalize_backend_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("empty".into());
    }
    // `127.0.0.1:8123` or `localhost:8123` typed without a scheme means http.
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let parsed = url::Url::parse(&candidate).map_err(|_| "invalid-url".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("unsupported-scheme".into());
    }
    if parsed.host_str().map_or(true, str::is_empty) {
        return Err("missing-host".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("credentials-not-allowed".into());
    }
    if parsed.path() != "/" || parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("path-not-allowed".into());
    }
    Ok(parsed.origin().ascii_serialization())
}

/// True when `origin` points at this machine (`localhost`, `127.0.0.0/8`,
/// `::1`).
fn is_loopback_origin(origin: &str) -> bool {
    match url::Url::parse(origin)
        .ok()
        .and_then(|u| u.host().map(|h| h.to_owned()))
    {
        Some(url::Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// On-disk shape of [`BACKEND_SETTINGS_FILE`].
#[derive(Debug, Default, Serialize, Deserialize)]
struct SavedBackendSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backend_url: Option<String>,
}

/// Read the saved backend URL. A missing, unreadable, or malformed file — or
/// a stored value that no longer validates — counts as "not saved", so a bad
/// file can never block the lower-precedence sources.
fn read_saved_backend_url(path: &Path) -> Option<String> {
    let contents = std::fs::read_to_string(path).ok()?;
    let settings: SavedBackendSettings = serde_json::from_str(&contents).ok()?;
    normalize_backend_url(settings.backend_url.as_deref()?).ok()
}

/// Save (`Some`) or clear (`None`) the backend URL. Writes go through a
/// temporary file and a rename so a crash never leaves a half-written file.
fn write_saved_backend_url(path: &Path, url: Option<&str>) -> Result<(), String> {
    let Some(url) = url else {
        return match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err.to_string()),
        };
    };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    let body = serde_json::to_string_pretty(&SavedBackendSettings {
        backend_url: Some(url.to_string()),
    })
    .map_err(|err| err.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, format!("{body}\n")).map_err(|err| err.to_string())?;
    std::fs::rename(&tmp, path).map_err(|err| err.to_string())
}

/// What the Studio UI shows about the backend connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendConnection {
    /// The endpoint every request goes to.
    endpoint: String,
    /// Which configuration source chose `endpoint`.
    source: EndpointSource,
    /// The URL saved from the UI, if any (it may be shadowed by
    /// `STUDIO_BACKEND_URL`).
    saved_url: Option<String>,
    /// Whether `endpoint` is on this machine.
    is_loopback: bool,
    /// Where the saved URL lives, for the UI to show.
    settings_path: Option<String>,
}

fn backend_settings_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(BACKEND_SETTINGS_FILE))
}

fn describe_backend_with_root(app: &tauri::AppHandle) -> (BackendConnection, Option<PathBuf>) {
    let settings_path = backend_settings_path(app);
    let saved_url = settings_path.as_deref().and_then(read_saved_backend_url);
    let (studio_root, dotenv_path) = locate_backend_config(
        std::env::var(STUDIO_ROOT_ENV).ok(),
        std::env::current_exe().ok(),
        app.path().app_config_dir().ok(),
        debug_build_root(),
    );
    let dotenv = dotenv_path.and_then(|path| std::fs::read_to_string(path).ok());
    let (endpoint, source) = resolve_backend_endpoint(
        std::env::var("STUDIO_BACKEND_URL").ok(),
        saved_url.clone(),
        std::env::var("API_PORT").ok(),
        dotenv.as_deref(),
    );
    (
        BackendConnection {
            is_loopback: is_loopback_origin(&endpoint),
            endpoint,
            source,
            saved_url,
            settings_path: settings_path.map(|path| path.display().to_string()),
        },
        studio_root,
    )
}

fn describe_backend(app: &tauri::AppHandle) -> BackendConnection {
    describe_backend_with_root(app).0
}

#[tauri::command]
fn get_backend_endpoint(app: tauri::AppHandle) -> String {
    describe_backend(&app).endpoint
}

/// The resolved endpoint plus why it was chosen, for the connection panel.
#[tauri::command]
fn get_backend_connection(app: tauri::AppHandle) -> BackendConnection {
    describe_backend(&app)
}

/// Save a backend URL from the Studio UI, or clear it with `null`/empty.
/// Invalid URLs are rejected before anything is written. This only changes
/// where the UI connects; it never starts a backend.
#[tauri::command]
fn save_backend_url(
    app: tauri::AppHandle,
    url: Option<String>,
) -> Result<BackendConnection, String> {
    let normalized = match url.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(value) => Some(normalize_backend_url(value)?),
    };
    let path = backend_settings_path(&app).ok_or_else(|| "no-config-dir".to_string())?;
    write_saved_backend_url(&path, normalized.as_deref())?;
    Ok(describe_backend(&app))
}

/// Set the OS autostart state for the Studio application.
///
/// Autostart defaults to disabled and is only changed by explicit user
/// request. Enabling autostart never implies starting Python, FastAPI, CUDA,
/// or model runtimes; this shell remains a UI/resident-wrapper only.
#[tauri::command]
fn set_autostart(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let autostart = app.autolaunch();
    if enabled {
        autostart.enable().map_err(|err| err.to_string())
    } else {
        autostart.disable().map_err(|err| err.to_string())
    }
}

/// Report whether OS autostart is currently enabled for this application.
#[tauri::command]
fn is_autostart_enabled(app: tauri::AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

fn build_app() -> tauri::Builder<tauri::Wry> {
    tauri::Builder::default()
        // A second instance focuses the already-running Studio window instead
        // of creating a duplicate resident process.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = windows::focus_main_window(app);
        }))
        // Autostart is registered but disabled by default (`set_autostart`).
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        // The global-shortcut plugin is installed without shortcuts so plugin
        // setup can never fail on registration; the shortcut is registered in
        // `setup` below in a non-fatal way.
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Owned by this function and the `setup`/final `run` closures below, so
    // the same supervisor instance both spawns the backend in the background
    // and tears it down on true app exit (never on close-to-tray, which only
    // hides the window and never reaches `RunEvent::Exit`).
    let supervisor = Arc::new(BackendSupervisor::default());

    let app = build_app()
        .setup({
            let supervisor = Arc::clone(&supervisor);
            move |app| {
                tray::create_tray(app.handle())?;
                // Register the global shortcut after plugin initialization. A
                // refusal (for example another application holding the platform
                // key combination) is logged but never fatal: shell, tray, Studio
                // window, and backend connection stay usable without it. Only a
                // malformed accelerator is rejected here and tested up front.
                if let Err(err) = app.global_shortcut().on_shortcut(
                    shortcuts::DEFAULT_SHORTCUT,
                    |app, _shortcut, event| {
                        if event.state() == ShortcutState::Pressed {
                            let _ = windows::focus_main_window(app);
                        }
                    },
                ) {
                    eprintln!("desktop: global shortcut registration failed (non-fatal): {err}");
                }

                // Backend supervisor: never block window/tray creation on the
                // network probe or the spawn+ready-poll, so it runs on a
                // background thread (see `backend_supervisor` for the hard
                // invariant this intentionally, narrowly relaxes).
                let (connection, studio_root) = describe_backend_with_root(app.handle());
                let endpoint = connection.endpoint;
                let supervisor = Arc::clone(&supervisor);
                std::thread::spawn(move || supervisor.ensure_running(&endpoint, studio_root));

                Ok(())
            }
        })
        // Close-to-tray for the Studio window only: closing hides the WebView
        // to the tray instead of terminating the application. This is scoped
        // to the `main` label so auxiliary windows (if any later appear) close
        // normally.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN_WINDOW_LABEL {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_autostart,
            is_autostart_enabled,
            get_backend_endpoint,
            get_backend_connection,
            save_backend_url
        ])
        .build(tauri::generate_context!())
        .expect("error while building Creative AI Studio desktop shell");

    app.run(move |_app_handle, event| {
        // Fires once, on true process exit (e.g. the tray "Quit" item calling
        // `app.exit(0)`) — never on close-to-tray. Terminates the supervised
        // backend, if one was spawned, so it never outlives this process.
        if let RunEvent::Exit = event {
            supervisor.shutdown();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{
        debug_build_root, dotenv_api_port, dotenv_value, is_loopback_origin, is_studio_root,
        locate_backend_config, locate_dotenv, locate_studio_root, normalize_backend_url, port_loopback_endpoint,
        read_saved_backend_url, resolve_backend_endpoint, write_saved_backend_url, DotenvPort,
        EndpointSource, FALLBACK_BACKEND_ENDPOINT,
    };
    use std::fs;
    use std::path::PathBuf;

    fn resolve(
        studio_backend_url: Option<&str>,
        api_port_env: Option<&str>,
        dotenv_contents: Option<&str>,
    ) -> String {
        resolve_with_saved(studio_backend_url, None, api_port_env, dotenv_contents).0
    }

    fn resolve_with_saved(
        studio_backend_url: Option<&str>,
        saved_url: Option<&str>,
        api_port_env: Option<&str>,
        dotenv_contents: Option<&str>,
    ) -> (String, EndpointSource) {
        resolve_backend_endpoint(
            studio_backend_url.map(String::from),
            saved_url.map(String::from),
            api_port_env.map(String::from),
            dotenv_contents,
        )
    }

    /// Fresh scratch directory under the system temp dir.
    fn scratch(name: &str) -> PathBuf {
        // Nanosecond timestamp keeps concurrent runs apart without touching
        // the process API that check_no_backend_spawn.py forbids.
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!("cas-desktop-test-{nanos}-{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_checkout(root: &PathBuf) {
        fs::create_dir_all(root.join("scripts")).unwrap();
        fs::create_dir_all(root.join("apps").join("api")).unwrap();
        fs::write(root.join("scripts").join("run_api_dev.sh"), "").unwrap();
    }

    #[test]
    fn falls_back_to_loopback_default_without_override() {
        assert_eq!(resolve(None, None, None), FALLBACK_BACKEND_ENDPOINT);
    }

    #[test]
    fn empty_studio_backend_url_falls_back() {
        assert_eq!(resolve(Some("  "), None, None), FALLBACK_BACKEND_ENDPOINT);
    }

    #[test]
    fn studio_backend_url_is_trimmed_and_used() {
        assert_eq!(
            resolve(Some("  http://127.0.0.1:8123  "), Some("9000"), None),
            "http://127.0.0.1:8123"
        );
    }

    #[test]
    fn env_api_port_builds_loopback_endpoint() {
        assert_eq!(resolve(None, Some("8123"), None), "http://127.0.0.1:8123");
    }

    #[test]
    fn dotenv_wins_over_env_api_port_like_run_api_dev() {
        // run_api_dev.sh sources .env with `set -a` after inheriting the
        // environment, so the .env value is what the backend binds.
        assert_eq!(
            resolve(None, Some("8123"), Some("API_PORT=9000")),
            "http://127.0.0.1:9000"
        );
    }

    #[test]
    fn env_api_port_used_when_dotenv_has_no_assignment() {
        assert_eq!(
            resolve(None, Some("8123"), Some("WEB_PORT=5173\n# API_PORT=9000\n")),
            "http://127.0.0.1:8123"
        );
    }

    #[test]
    fn empty_dotenv_assignment_means_backend_default() {
        // `API_PORT=` in .env clears the exported value; the backend then
        // uses `${API_PORT:-8000}`.
        assert_eq!(
            resolve(None, Some("8123"), Some("API_PORT=\n")),
            FALLBACK_BACKEND_ENDPOINT
        );
    }

    #[test]
    fn dotenv_api_port_used_when_no_environment_override() {
        assert_eq!(
            resolve(
                None,
                None,
                Some("API_PORT=8123\n# API_PORT=9999\nWEB_PORT=5173\n")
            ),
            "http://127.0.0.1:8123"
        );
    }

    #[test]
    fn last_dotenv_assignment_wins_like_shell_source() {
        assert_eq!(
            dotenv_api_port("API_PORT=8123\nAPI_PORT=9000\n"),
            DotenvPort::Port(9000)
        );
        assert_eq!(
            resolve(None, None, Some("API_PORT=8123\nexport API_PORT=9000\n")),
            "http://127.0.0.1:9000"
        );
    }

    #[test]
    fn invalid_dotenv_port_falls_through_to_env() {
        assert_eq!(
            resolve(None, Some("8123"), Some("API_PORT=not-a-port")),
            "http://127.0.0.1:8123"
        );
    }

    #[test]
    fn invalid_env_port_falls_back_to_default() {
        assert_eq!(
            resolve(None, Some("not-a-port"), None),
            FALLBACK_BACKEND_ENDPOINT
        );
    }

    #[test]
    fn studio_backend_url_beats_every_port_source() {
        assert_eq!(
            resolve(
                Some("http://10.0.0.5:9999"),
                Some("8123"),
                Some("API_PORT=9000")
            ),
            "http://10.0.0.5:9999"
        );
    }

    #[test]
    fn dotenv_parser_accepts_export_quotes_and_inline_comment() {
        assert_eq!(
            dotenv_api_port("export API_PORT='8123'\n"),
            DotenvPort::Port(8123)
        );
        assert_eq!(
            dotenv_api_port("API_PORT=\"8123\"\n"),
            DotenvPort::Port(8123)
        );
        assert_eq!(
            dotenv_api_port("API_PORT=8123 # dev\n"),
            DotenvPort::Port(8123)
        );
        assert_eq!(dotenv_api_port("  API_PORT=8123\n"), DotenvPort::Port(8123));
    }

    #[test]
    fn dotenv_parser_ignores_comments_other_vars_zero_and_garbage() {
        assert_eq!(dotenv_api_port("# API_PORT=8123\n"), DotenvPort::Unset);
        assert_eq!(dotenv_api_port("WEB_PORT=8123\n"), DotenvPort::Unset);
        assert_eq!(dotenv_api_port("API_PORT=0\n"), DotenvPort::Invalid);
        assert_eq!(
            dotenv_api_port("API_PORT=not-a-port\n"),
            DotenvPort::Invalid
        );
        assert_eq!(dotenv_api_port("API_PORT=\n"), DotenvPort::Empty);
        assert_eq!(dotenv_api_port(""), DotenvPort::Unset);
    }

    #[test]
    fn port_loopback_rejects_zero_and_overflow() {
        assert_eq!(port_loopback_endpoint(Some(String::from("0"))), None);
        assert_eq!(port_loopback_endpoint(Some(String::from("999999"))), None);
        assert_eq!(port_loopback_endpoint(None), None);
    }

    #[test]
    fn explicit_studio_root_is_authoritative() {
        let other = scratch("explicit-other");
        fs::write(other.join(".env"), "API_PORT=9000\n").unwrap();
        assert_eq!(
            locate_dotenv(Some("/srv/studio".into()), None, Some(other.clone()), None),
            Some(PathBuf::from("/srv/studio/.env"))
        );
        // Blank override is ignored.
        assert_eq!(
            locate_dotenv(Some("  ".into()), None, Some(other.clone()), None),
            Some(other.join(".env"))
        );
    }

    #[test]
    fn executable_inside_a_checkout_uses_that_checkout() {
        let root = scratch("exe-root");
        make_checkout(&root);
        fs::write(root.join(".env"), "API_PORT=8123\n").unwrap();
        let config = scratch("exe-config");
        fs::write(config.join(".env"), "API_PORT=9000\n").unwrap();
        let exe =
            root.join("apps/desktop/src-tauri/target/release/bundle/X.app/Contents/MacOS/bin");
        assert!(is_studio_root(&root));
        assert_eq!(
            locate_dotenv(None, Some(exe), Some(config), None),
            Some(root.join(".env"))
        );
    }

    #[test]
    fn installed_app_uses_app_config_dir_not_build_checkout() {
        let config = scratch("installed-config");
        fs::write(config.join(".env"), "API_PORT=8123\n").unwrap();
        let exe = PathBuf::from("/Applications/Creative AI Studio.app/Contents/MacOS/bin");
        assert_eq!(
            locate_dotenv(None, Some(exe.clone()), Some(config.clone()), None),
            Some(config.join(".env"))
        );
        // Nothing configured: no .env at all (release builds pass no build root).
        let empty = scratch("installed-empty");
        assert_eq!(locate_dotenv(None, Some(exe), Some(empty), None), None);
    }

    #[test]
    fn debug_build_root_is_only_a_last_resort() {
        let build_root = scratch("debug-root");
        make_checkout(&build_root);
        fs::write(build_root.join(".env"), "API_PORT=8123\n").unwrap();
        assert_eq!(
            locate_dotenv(None, None, None, Some(build_root.clone())),
            Some(build_root.join(".env"))
        );
        if cfg!(debug_assertions) {
            assert!(debug_build_root()
                .expect("debug build exposes the checkout")
                .join("apps")
                .join("api")
                .is_dir());
        } else {
            assert_eq!(debug_build_root(), None);
        }
    }

    #[test]
    fn saved_url_beats_dotenv_and_env_port_but_not_studio_backend_url() {
        assert_eq!(
            resolve_with_saved(
                None,
                Some("http://127.0.0.1:8200"),
                Some("8123"),
                Some("API_PORT=9000")
            ),
            ("http://127.0.0.1:8200".to_string(), EndpointSource::Saved)
        );
        assert_eq!(
            resolve_with_saved(
                Some("http://127.0.0.1:8300"),
                Some("http://127.0.0.1:8200"),
                None,
                None
            ),
            ("http://127.0.0.1:8300".to_string(), EndpointSource::EnvUrl)
        );
    }

    #[test]
    fn resolve_reports_each_source() {
        assert_eq!(
            resolve_with_saved(None, None, None, None).1,
            EndpointSource::Default
        );
        assert_eq!(
            resolve_with_saved(None, None, Some("8123"), None).1,
            EndpointSource::EnvPort
        );
        assert_eq!(
            resolve_with_saved(None, None, None, Some("API_PORT=9000")).1,
            EndpointSource::Dotenv
        );
        assert_eq!(
            resolve_with_saved(None, None, None, Some("API_PORT=\n")),
            (
                FALLBACK_BACKEND_ENDPOINT.to_string(),
                EndpointSource::Dotenv
            )
        );
    }

    #[test]
    fn normalize_backend_url_keeps_only_the_origin() {
        assert_eq!(
            normalize_backend_url(" http://127.0.0.1:8123/ "),
            Ok("http://127.0.0.1:8123".into())
        );
        assert_eq!(
            normalize_backend_url("http://LOCALHOST:8000"),
            Ok("http://localhost:8000".into())
        );
        assert_eq!(
            normalize_backend_url("https://studio.example.ts.net"),
            Ok("https://studio.example.ts.net".into())
        );
        assert_eq!(
            normalize_backend_url("http://[::1]:8000"),
            Ok("http://[::1]:8000".into())
        );
        // No scheme typed: http is assumed.
        assert_eq!(
            normalize_backend_url("127.0.0.1:8123"),
            Ok("http://127.0.0.1:8123".into())
        );
        assert_eq!(
            normalize_backend_url("localhost:8123"),
            Ok("http://localhost:8123".into())
        );
        // A default port is dropped, like a browser origin.
        assert_eq!(
            normalize_backend_url("http://127.0.0.1:80"),
            Ok("http://127.0.0.1".into())
        );
    }

    #[test]
    fn normalize_backend_url_rejects_what_would_break_requests() {
        for (input, reason) in [
            ("", "empty"),
            ("   ", "empty"),
            ("not a url", "invalid-url"),
            ("ftp://127.0.0.1:8000", "unsupported-scheme"),
            ("file:///tmp/x", "unsupported-scheme"),
            ("http://user:pw@127.0.0.1:8000", "credentials-not-allowed"),
            ("http://127.0.0.1:8000/api", "path-not-allowed"),
            ("http://127.0.0.1:8000/?x=1", "path-not-allowed"),
            ("http://127.0.0.1:8000/#top", "path-not-allowed"),
            ("http://127.0.0.1:99999", "invalid-url"),
        ] {
            assert_eq!(
                normalize_backend_url(input),
                Err(reason.to_string()),
                "{input}"
            );
        }
    }

    #[test]
    fn loopback_detection_covers_localhost_v4_and_v6() {
        assert!(is_loopback_origin("http://127.0.0.1:8000"));
        assert!(is_loopback_origin("http://127.0.0.2:8000"));
        assert!(is_loopback_origin("http://localhost:8000"));
        assert!(is_loopback_origin("http://[::1]:8000"));
        assert!(!is_loopback_origin("http://192.168.1.20:8000"));
        assert!(!is_loopback_origin("https://studio.example.ts.net"));
        assert!(!is_loopback_origin("garbage"));
    }

    #[test]
    fn saved_backend_url_round_trips_and_clears() {
        let dir = scratch("saved-roundtrip");
        let path = dir.join("nested").join("backend.json");
        assert_eq!(read_saved_backend_url(&path), None);
        write_saved_backend_url(&path, Some("http://127.0.0.1:8123")).unwrap();
        assert_eq!(
            read_saved_backend_url(&path),
            Some("http://127.0.0.1:8123".into())
        );
        assert!(!path.with_extension("json.tmp").exists());
        write_saved_backend_url(&path, None).unwrap();
        assert!(!path.exists());
        // Clearing twice is fine.
        write_saved_backend_url(&path, None).unwrap();
    }

    #[test]
    fn malformed_saved_settings_are_ignored() {
        let dir = scratch("saved-bad");
        let path = dir.join("backend.json");
        fs::write(&path, "{not json").unwrap();
        assert_eq!(read_saved_backend_url(&path), None);
        fs::write(&path, r#"{"backend_url": "http://127.0.0.1:8000/api"}"#).unwrap();
        assert_eq!(read_saved_backend_url(&path), None);
        fs::write(&path, r#"{}"#).unwrap();
        assert_eq!(read_saved_backend_url(&path), None);
    }

    #[test]
    fn studio_root_explicit_env_must_actually_look_like_a_checkout() {
        let real = scratch("studio-root-explicit-real");
        make_checkout(&real);
        assert_eq!(
            locate_studio_root(Some(real.to_string_lossy().into_owned()), None, None, None),
            Some(real)
        );

        // An env var pointing at a directory that isn't a checkout must not
        // be trusted (unlike `.env` lookup, there is nothing safe to spawn
        // against here).
        let not_a_checkout = scratch("studio-root-explicit-fake");
        assert_eq!(
            locate_studio_root(
                Some(not_a_checkout.to_string_lossy().into_owned()),
                None,
                None,
                None
            ),
            None
        );
    }

    #[test]
    fn studio_root_falls_back_to_executable_ancestor_then_debug_root() {
        let exe_root = scratch("studio-root-exe");
        make_checkout(&exe_root);
        let exe = exe_root.join("apps/desktop/src-tauri/target/release/bundle/X/bin");
        assert_eq!(
            locate_studio_root(None, Some(exe), None, None),
            Some(exe_root.clone())
        );

        let debug_root = scratch("studio-root-debug");
        make_checkout(&debug_root);
        assert_eq!(
            locate_studio_root(None, None, None, Some(debug_root.clone())),
            Some(debug_root)
        );

        // Neither an executable ancestor nor a debug root that's a real
        // checkout: nothing to spawn against.
        assert_eq!(locate_studio_root(None, None, None, None), None);
    }

    #[test]
    fn studio_root_app_config_dir_is_never_a_candidate() {
        // `locate_dotenv` treats the app config dir as a valid `.env`
        // location for an installed app, but it is never an actual checkout
        // (no `apps/api`, no `venv`) — the supervisor must not try to spawn
        // from it.
        let config = scratch("studio-root-app-config-is-not-a-checkout");
        fs::write(config.join(".env"), "API_PORT=8123\n").unwrap();
        assert!(!is_studio_root(&config));
    }

    #[test]
    fn studio_root_named_in_app_config_dotenv_is_used_by_an_installed_app() {
        // An installed macOS .app opened from Finder never sees the shell's
        // CREATIVE_AI_STUDIO_ROOT and is not inside a checkout, so the line
        // in <app config dir>/.env is its only way to find the backend.
        let root = scratch("studio-root-app-config-named");
        make_checkout(&root);
        let dotenv = format!(
            "API_PORT=8000\nCREATIVE_AI_STUDIO_ROOT=\"{}\"\n",
            root.display()
        );
        let installed_exe = PathBuf::from("/Applications/Creative AI Studio.app/Contents/MacOS/x");
        assert_eq!(
            locate_studio_root(None, Some(installed_exe), Some(&dotenv), None),
            Some(root.clone())
        );

        // The process environment still wins over the file.
        let env_root = scratch("studio-root-app-config-env-wins");
        make_checkout(&env_root);
        assert_eq!(
            locate_studio_root(
                Some(env_root.to_string_lossy().into_owned()),
                None,
                Some(&dotenv),
                None
            ),
            Some(env_root)
        );

        // A named directory that is not a checkout is ignored.
        let fake = scratch("studio-root-app-config-fake");
        let bad = format!("CREATIVE_AI_STUDIO_ROOT={}\n", fake.display());
        assert_eq!(locate_studio_root(None, None, Some(&bad), None), None);
    }

    #[test]
    fn installed_root_only_config_uses_nondefault_checkout_port() {
        let root = scratch("studio root 日本語");
        make_checkout(&root);
        fs::write(root.join(".env"), "API_PORT=18000\n").unwrap();
        let config = scratch("installed-config-root-only");
        fs::write(
            config.join(".env"),
            format!("\u{feff}CREATIVE_AI_STUDIO_ROOT=\"{}\"\n", root.display()),
        )
        .unwrap();
        let (resolved_root, dotenv) = locate_backend_config(None, None, Some(config.clone()), None);
        assert_eq!(resolved_root, Some(root.clone()));
        assert_eq!(dotenv, Some(root.join(".env")));
        let contents = fs::read_to_string(dotenv.unwrap()).unwrap();
        assert_eq!(
            resolve_with_saved(None, None, None, Some(&contents)),
            ("http://127.0.0.1:18000".to_string(), EndpointSource::Dotenv)
        );
        assert_eq!(
            resolve_with_saved(None, Some("http://127.0.0.1:8200"), None, Some(&contents)),
            ("http://127.0.0.1:8200".to_string(), EndpointSource::Saved)
        );
        // A stale app-config port must not redirect to an unrelated 8000 server.
        fs::write(
            config.join(".env"),
            format!("API_PORT=8000\nCREATIVE_AI_STUDIO_ROOT=\"{}\"\n", root.display()),
        )
        .unwrap();
        assert_eq!(locate_backend_config(None, None, Some(config.clone()), None).1, Some(root.join(".env")));
        fs::remove_file(root.join(".env")).unwrap();
        assert_eq!(locate_backend_config(None, None, Some(config.clone()), None).1, Some(config.join(".env")));
    }

    #[test]
    fn invalid_explicit_or_configured_root_does_not_spawn_from_other_checkout() {
        let actual = scratch("actual-checkout");
        make_checkout(&actual);
        let fake = scratch("not-a-checkout");
        let exe = actual.join("apps/desktop/target/bin");
        assert_eq!(
            locate_studio_root(Some(fake.to_string_lossy().into_owned()), Some(exe), None, Some(actual.clone())),
            None
        );
        let config = format!("CREATIVE_AI_STUDIO_ROOT=\"{}\"\n", fake.display());
        assert_eq!(locate_studio_root(None, None, Some(&config), Some(actual)), None);
    }

    #[test]
    fn dotenv_value_reads_the_last_assignment_like_a_shell() {
        assert_eq!(dotenv_value("", "K"), None);
        assert_eq!(dotenv_value("K=\n", "K"), None);
        assert_eq!(dotenv_value("K=a\nK=b\n", "K"), Some("b".to_string()));
        assert_eq!(
            dotenv_value("export K='/x y'\n", "K"),
            Some("/x y".to_string())
        );
        assert_eq!(
            dotenv_value("K=\"C:\\S\"\n", "K"),
            Some("C:\\S".to_string())
        );
        assert_eq!(dotenv_value("K=/x # note\n", "K"), Some("/x".to_string()));
        assert_eq!(dotenv_value("# K=/x\nKK=/y\n", "K"), None);
    }

    #[test]
    fn dotenv_written_by_windows_powershell_with_a_bom_is_read() {
        let contents = "\u{feff}API_PORT=8123\nCREATIVE_AI_STUDIO_ROOT=\"C:\\R\"\n";
        assert_eq!(dotenv_api_port(contents), DotenvPort::Port(8123));
        assert_eq!(
            dotenv_value(
                "\u{feff}CREATIVE_AI_STUDIO_ROOT=/r\n",
                "CREATIVE_AI_STUDIO_ROOT"
            ),
            Some("/r".to_string())
        );
    }
}
