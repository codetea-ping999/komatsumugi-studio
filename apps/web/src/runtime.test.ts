import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BrowserRuntime,
  DesktopRuntime,
  detectStudioRuntime,
  isLoopbackUrl,
  normalizeBackendUrl,
} from "./runtime";

describe("StudioRuntime", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it("BrowserRuntime falls back to the loopback endpoint", async () => {
    const runtime = new BrowserRuntime();
    expect(runtime.name).toBe("browser");
    await expect(runtime.resolveBackendBaseUrl()).resolves.toBe("http://127.0.0.1:8000");
  });

  it("BrowserRuntime honors VITE_API_BASE_URL and trims a trailing slash", async () => {
    const previous = import.meta.env.VITE_API_BASE_URL;
    import.meta.env.VITE_API_BASE_URL = "http://127.0.0.1:8123/";
    try {
      const runtime = new BrowserRuntime();
      await expect(runtime.resolveBackendBaseUrl()).resolves.toBe("http://127.0.0.1:8123");
    } finally {
      if (previous === undefined) {
        delete import.meta.env.VITE_API_BASE_URL;
      } else {
        import.meta.env.VITE_API_BASE_URL = previous;
      }
    }
  });

  it("DesktopRuntime resolves the endpoint over Tauri IPC", async () => {
    window.__TAURI_INTERNALS__ = {
      invoke: vi.fn().mockResolvedValue("http://127.0.0.1:8123/"),
    };
    const runtime = new DesktopRuntime();
    expect(runtime.name).toBe("desktop");
    await expect(runtime.resolveBackendBaseUrl()).resolves.toBe("http://127.0.0.1:8123");
  });

  it("DesktopRuntime falls back to the loopback endpoint without IPC", async () => {
    window.__TAURI_INTERNALS__ = {};
    const runtime = new DesktopRuntime();
    await expect(runtime.resolveBackendBaseUrl()).resolves.toBe("http://127.0.0.1:8000");
  });

  it("detectStudioRuntime selects DesktopRuntime when Tauri IPC is present", () => {
    window.__TAURI_INTERNALS__ = { invoke: vi.fn() };
    expect(detectStudioRuntime().name).toBe("desktop");
  });

  it("detectStudioRuntime selects BrowserRuntime without Tauri IPC", () => {
    expect(detectStudioRuntime().name).toBe("browser");
  });

  it("BrowserRuntime describes its build-time endpoint as read-only", async () => {
    // setup.sh writes apps/web/.env; this test is about the built-in default.
    vi.stubEnv("VITE_API_BASE_URL", undefined);
    await expect(new BrowserRuntime().describeBackend()).resolves.toEqual({
      endpoint: "http://127.0.0.1:8000",
      source: "default",
      savedUrl: null,
      isLoopback: true,
      settingsPath: null,
      canEdit: false,
    });
  });

  it("DesktopRuntime describes and saves the endpoint over IPC", async () => {
    const invoke = vi.fn().mockResolvedValue({
      endpoint: "http://127.0.0.1:8123/",
      source: "saved",
      savedUrl: "http://127.0.0.1:8123",
      isLoopback: true,
      settingsPath: "/config/backend.json",
    });
    window.__TAURI_INTERNALS__ = { invoke };
    const runtime = new DesktopRuntime();
    const expected = {
      endpoint: "http://127.0.0.1:8123",
      source: "saved",
      savedUrl: "http://127.0.0.1:8123",
      isLoopback: true,
      settingsPath: "/config/backend.json",
      canEdit: true,
    };
    await expect(runtime.describeBackend()).resolves.toEqual(expected);
    expect(invoke).toHaveBeenLastCalledWith("get_backend_connection");
    await expect(runtime.saveBackendUrl("http://127.0.0.1:8123")).resolves.toEqual(expected);
    expect(invoke).toHaveBeenLastCalledWith("save_backend_url", { url: "http://127.0.0.1:8123" });
  });

  it("normalizeBackendUrl mirrors the shell's validation", () => {
    expect(normalizeBackendUrl(" http://127.0.0.1:8123/ ")).toEqual({ ok: true, url: "http://127.0.0.1:8123" });
    expect(normalizeBackendUrl("localhost:8123")).toEqual({ ok: true, url: "http://localhost:8123" });
    expect(normalizeBackendUrl("https://studio.example.ts.net")).toEqual({
      ok: true,
      url: "https://studio.example.ts.net",
    });
    for (const [input, problem] of [
      ["", "empty"],
      ["not a url", "invalid-url"],
      ["ftp://127.0.0.1:8000", "unsupported-scheme"],
      ["http://user:pw@127.0.0.1:8000", "credentials-not-allowed"],
      ["http://127.0.0.1:8000/api", "path-not-allowed"],
      ["http://127.0.0.1:8000/?x=1", "path-not-allowed"],
      ["http://127.0.0.1:8000/#", "path-not-allowed"],
      ["http://127.0.0.1:99999", "invalid-url"],
    ] as const) {
      expect(normalizeBackendUrl(input)).toEqual({ ok: false, problem });
    }
  });

  it("isLoopbackUrl recognises this machine only", () => {
    expect(isLoopbackUrl("http://127.0.0.1:8000")).toBe(true);
    expect(isLoopbackUrl("http://localhost:8000")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:8000")).toBe(true);
    expect(isLoopbackUrl("http://192.168.1.20:8000")).toBe(false);
    expect(isLoopbackUrl("nonsense")).toBe(false);
  });
});
