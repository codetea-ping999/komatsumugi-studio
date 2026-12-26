import {
  DesktopRuntime,
  detectStudioRuntime,
  type BackendConnectionInfo,
  type StudioRuntime,
} from "./runtime";

const DEFAULT_LOOPBACK_BASE_URL = "http://127.0.0.1:8000";

/**
 * Resolve the active runtime once at module load. The browser endpoint is known
 * synchronously (build-time env / loopback fallback), so `requestJson` keeps
 * exactly the same fetch timing as the pre-desktop implementation. The desktop
 * endpoint comes from a cached Tauri IPC call and is awaited on first request.
 */
const activeRuntime: StudioRuntime = detectStudioRuntime();

let resolvedBaseUrl: string | null = null;
let baseUrlPromise: Promise<string> | null = null;

const isBrowserRuntime = activeRuntime.name === "browser";

if (isBrowserRuntime) {
  const browserRuntime = activeRuntime as import("./runtime").BrowserRuntime;
  resolvedBaseUrl = browserRuntime.configuredBaseUrl();
}

function resolveBackendBaseUrl(): Promise<string> {
  baseUrlPromise ??= activeRuntime
    .resolveBackendBaseUrl()
    .then((value) => {
      resolvedBaseUrl = value;
      return value;
    })
    .catch(() => {
      resolvedBaseUrl = DEFAULT_LOOPBACK_BASE_URL;
      return resolvedBaseUrl;
    });
  return baseUrlPromise;
}

/** Which runtime this UI runs in ("desktop" inside the Tauri shell). */
export function activeRuntimeName(): StudioRuntime["name"] {
  return activeRuntime.name;
}

/**
 * Describe where requests go and why. On desktop this also re-reads the
 * shell's configuration, so an edited `.env` or saved URL takes effect on the
 * next request without restarting the app. The browser path is untouched.
 */
export async function describeBackendConnection(): Promise<BackendConnectionInfo> {
  const info = await activeRuntime.describeBackend();
  if (!isBrowserRuntime) {
    resolvedBaseUrl = info.endpoint;
    baseUrlPromise = Promise.resolve(info.endpoint);
  }
  return info;
}

/** Save (or clear with `null`) the desktop backend URL and use it at once. */
export async function saveBackendUrl(url: string | null): Promise<BackendConnectionInfo> {
  if (!(activeRuntime instanceof DesktopRuntime)) {
    throw new Error("no-ipc");
  }
  const info = await activeRuntime.saveBackendUrl(url);
  resolvedBaseUrl = info.endpoint;
  baseUrlPromise = Promise.resolve(info.endpoint);
  return info;
}

export type BackendProbeResult =
  | { ok: true }
  | { ok: false; reason: "unreachable" | "timeout" | "unexpected"; detail?: string };

/**
 * Check `<baseUrl>/health` without changing the active endpoint, so a URL can
 * be tested before it is saved.
 */
export async function probeBackendHealth(
  baseUrl: string,
  timeoutMs = 5_000,
): Promise<BackendProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/health`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, reason: "unexpected", detail: `${response.status}` };
    }
    const payload = (await response.json().catch(() => null)) as { status?: unknown } | null;
    return payload?.status === "ok"
      ? { ok: true }
      : { ok: false, reason: "unexpected" };
  } catch (error) {
    return controller.signal.aborted
      ? { ok: false, reason: "timeout" }
      : {
          ok: false,
          reason: "unreachable",
          detail: error instanceof Error ? error.message : undefined,
        };
  } finally {
    clearTimeout(timer);
  }
}

function currentBaseUrlSync(): string {
  return resolvedBaseUrl ?? DEFAULT_LOOPBACK_BASE_URL;
}

export class StudioHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "StudioHttpError";
    this.status = status;
  }
}

/** A failed API call, with the machine-readable `code` the API sent, if any. */
export class ApiError extends StudioHttpError {
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message, status);
    this.name = "ApiError";
    this.code = code;
  }
}

function readErrorCode(detail: unknown): string | null {
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    const code = (detail as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

export function formatApiErrorDetail(detail: unknown): string {
  if (typeof detail === "string") {
    return detail;
  }
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    const message = (detail as { message?: unknown }).message;
    return typeof message === "string" ? message : "";
  }
  if (!Array.isArray(detail)) {
    return "";
  }

  return detail
    .map((item) => {
      if (!item || typeof item !== "object") {
        return "";
      }
      const payload = item as { loc?: unknown; msg?: unknown };
      const loc = Array.isArray(payload.loc)
        ? payload.loc.map((part) => String(part)).join(".")
        : "";
      const message = typeof payload.msg === "string" ? payload.msg : "";
      return loc ? (message ? `${loc}: ${message}` : loc) : message;
    })
    .filter(Boolean)
    .join("; ");
}

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  // Browser fetch timing must stay identical to the pre-desktop
  // implementation: the endpoint is known synchronously and no IPC await is
  // inserted before `fetch`. The desktop path resolves (and caches) once.
  const base = isBrowserRuntime
    ? currentBaseUrlSync()
    : (resolvedBaseUrl ?? await resolveBackendBaseUrl());
  const response = await fetch(`${base}${path}`, init);
  const responseText = await response.text();
  if (!response.ok) {
    let detail = responseText;
    let code: string | null = null;
    try {
      const parsed = JSON.parse(responseText) as { detail?: unknown };
      detail = formatApiErrorDetail(parsed.detail) || detail;
      code = readErrorCode(parsed.detail);
    } catch {
      // Keep the raw response text when the API does not return JSON.
    }
    throw new ApiError(
      detail || `${response.status} ${response.statusText}`,
      response.status,
      code,
    );
  }
  return responseText ? (JSON.parse(responseText) as T) : (undefined as T);
}

/** Serves the file as an attachment, named after its prompt and date. */
export function assetDownloadUrl(assetId: string): string {
  return `${currentBaseUrlSync()}/gallery/${encodeURIComponent(assetId)}/download`;
}

export function createOutputUrl(pathValue: string | null | undefined): string | null {
  if (!pathValue) {
    return null;
  }

  const normalized = pathValue.replace(/\\/g, "/");
  if (/^https?:\/\//i.test(normalized)) {
    return normalized;
  }

  const relativePath = normalized.replace(/^\.?\//, "");
  const base = currentBaseUrlSync();

  // The folder the outputs live in may have any name (OUTPUT_DIR), so the last
  // known per-media folder in the path decides where the served part starts.
  const rooted = `/${relativePath}`;
  let start = Math.max(
    ...["images", "audio", "videos", "models3d", "text", "exports"].map((child) =>
      rooted.lastIndexOf(`/${child}/`),
    ),
  );
  if (start >= 0) {
    if (rooted.slice(0, start).endsWith("/exports")) {
      start -= "/exports".length;
    }
    return `${base}/outputs${rooted.slice(start)}`;
  }

  const outputMarker = "/outputs/";
  const outputMarkerIndex = normalized.lastIndexOf(outputMarker);
  if (outputMarkerIndex >= 0) {
    return `${base}${normalized.slice(outputMarkerIndex)}`;
  }

  if (relativePath.startsWith("outputs/")) {
    return `${base}/${relativePath}`;
  }

  return null;
}