/**
 * Backend endpoint resolution for the Studio UI.
 *
 * ADR `docs/desktop/architecture-decision.md` ¶3 requires the packaged desktop
 * bundle to not depend solely on build-time `VITE_API_BASE_URL`. This boundary
 * selects a runtime strategy so React features never touch the renderer
 * transport directly:
 *
 * - `BrowserRuntime` resolves from `VITE_API_BASE_URL` with the loopback
 *   default as the final fallback (the existing browser behavior);
 * - `DesktopRuntime` resolves the endpoint from the Tauri shell over IPC, so
 *   a supported non-default backend port stays usable without rebuilding.
 */

const LOOPBACK_FALLBACK = "http://127.0.0.1:8000";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: {
      invoke?: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
    };
  }
}

/**
 * Which configuration chose the backend endpoint. Desktop values mirror the
 * Rust shell's `EndpointSource`; `build-env` / `default` cover the browser.
 */
export type BackendEndpointSource =
  | "env-url"
  | "saved"
  | "dotenv"
  | "env-port"
  | "build-env"
  | "default";

export interface BackendConnectionInfo {
  /** Endpoint every request goes to. */
  endpoint: string;
  source: BackendEndpointSource;
  /** URL saved from the UI (desktop only); may be shadowed by `env-url`. */
  savedUrl: string | null;
  isLoopback: boolean;
  /** Where the saved URL is stored (desktop only). */
  settingsPath: string | null;
  /** Whether this runtime can save a backend URL from the UI. */
  canEdit: boolean;
}

export interface StudioRuntime {
  name: "browser" | "desktop";
  resolveBackendBaseUrl(): Promise<string>;
  describeBackend(): Promise<BackendConnectionInfo>;
}

export function isLoopbackUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "[::1]" ||
      host === "::1" ||
      /^127(\.\d{1,3}){3}$/.test(host)
    );
  } catch {
    return false;
  }
}

export type BackendUrlProblem =
  | "empty"
  | "invalid-url"
  | "unsupported-scheme"
  | "missing-host"
  | "credentials-not-allowed"
  | "path-not-allowed";

/**
 * Client-side mirror of the shell's `normalize_backend_url`, for instant
 * feedback before saving. The Rust shell re-validates and is authoritative.
 */
export function normalizeBackendUrl(
  input: string,
): { ok: true; url: string } | { ok: false; problem: BackendUrlProblem } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, problem: "empty" };
  }
  const candidate = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, problem: "invalid-url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, problem: "unsupported-scheme" };
  }
  if (!parsed.hostname) {
    return { ok: false, problem: "missing-host" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, problem: "credentials-not-allowed" };
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash || /[?#]/.test(candidate)) {
    return { ok: false, problem: "path-not-allowed" };
  }
  return { ok: true, url: parsed.origin };
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

export class BrowserRuntime implements StudioRuntime {
  readonly name = "browser" as const;

  /** Synchronous browser resolution; used so `requestJson` never needs to
   * await an endpoint in the browser path (preserves existing fetch timing). */
  configuredBaseUrl(): string {
    const configured = import.meta.env.VITE_API_BASE_URL as string | undefined;
    return trimTrailingSlash(configured ?? LOOPBACK_FALLBACK);
  }

  async resolveBackendBaseUrl(): Promise<string> {
    return this.configuredBaseUrl();
  }

  async describeBackend(): Promise<BackendConnectionInfo> {
    const endpoint = this.configuredBaseUrl();
    const configured = import.meta.env.VITE_API_BASE_URL as string | undefined;
    return {
      endpoint,
      source: configured ? "build-env" : "default",
      savedUrl: null,
      isLoopback: isLoopbackUrl(endpoint),
      settingsPath: null,
      canEdit: false,
    };
  }
}

type DesktopBackendConnection = {
  endpoint: string;
  source: BackendEndpointSource;
  savedUrl: string | null;
  isLoopback: boolean;
  settingsPath: string | null;
};

function fromDesktopConnection(payload: DesktopBackendConnection): BackendConnectionInfo {
  return {
    endpoint: trimTrailingSlash(payload.endpoint),
    source: payload.source,
    savedUrl: payload.savedUrl ?? null,
    isLoopback: Boolean(payload.isLoopback),
    settingsPath: payload.settingsPath ?? null,
    canEdit: true,
  };
}

export class DesktopRuntime implements StudioRuntime {
  readonly name = "desktop" as const;

  async resolveBackendBaseUrl(): Promise<string> {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === "function") {
      const resolved = await invoke<string>("get_backend_endpoint");
      if (typeof resolved === "string" && resolved) {
        return trimTrailingSlash(resolved);
      }
    }
    return LOOPBACK_FALLBACK;
  }

  async describeBackend(): Promise<BackendConnectionInfo> {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === "function") {
      const payload = await invoke<DesktopBackendConnection>("get_backend_connection");
      if (payload && typeof payload.endpoint === "string") {
        return fromDesktopConnection(payload);
      }
    }
    const endpoint = await this.resolveBackendBaseUrl();
    return {
      endpoint,
      source: "default",
      savedUrl: null,
      isLoopback: isLoopbackUrl(endpoint),
      settingsPath: null,
      canEdit: false,
    };
  }

  /**
   * Save (or clear with `null`) the backend URL in the shell's app config
   * dir. Rejects with the shell's validation code for a bad URL. This only
   * changes where the UI connects; the shell never starts a backend.
   */
  async saveBackendUrl(url: string | null): Promise<BackendConnectionInfo> {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke !== "function") {
      throw new Error("no-ipc");
    }
    const payload = await invoke<DesktopBackendConnection>("save_backend_url", { url });
    return fromDesktopConnection(payload);
  }
}

export function detectStudioRuntime(): StudioRuntime {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__?.invoke) {
    return new DesktopRuntime();
  }
  return new BrowserRuntime();
}