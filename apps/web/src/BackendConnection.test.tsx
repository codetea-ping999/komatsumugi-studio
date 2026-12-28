// @vitest-environment-options {"url":"http://localhost:18763/"}

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The API-offline experience (#501/#502/#503). `studioClient` picks its
 * runtime when the module loads, so each test imports App afresh after
 * deciding whether the Tauri shell is present.
 */

type Fetcher = (url: URL, init?: RequestInit) => Response | Promise<Response>;

const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/** Enough of the API for App to settle on an empty, connected studio. */
function onlineResponse(url: URL): Response {
  switch (url.pathname) {
    case "/health":
      return json({ status: "ok" });
    case "/models":
      return json({ models: [] });
    case "/catalog/loras":
      return json({ items: [] });
    case "/metrics/summary":
      return json({
        total_jobs: 0,
        succeeded_jobs: 0,
        failed_jobs: 0,
        running_jobs: 0,
        success_rate: 0,
        average_quality_score: null,
        average_semantic_alignment_score: null,
        average_creative_alignment_score: null,
        feedback_total: 0,
        feedback_coverage_rate: 0,
        by_media: {},
      });
    case "/gallery/stats":
      return json({
        total_items: 0,
        total_by_media_type: {},
        total_by_project: {},
        average_quality_score: null,
        total_reuse_count: 0,
        total_export_count: 0,
      });
    case "/stories":
    case "/batches":
      return json({ items: [] });
    default:
      return json([]);
  }
}

let fetcher: Fetcher;
const fetchedOrigins: string[] = [];

beforeEach(() => {
  vi.resetModules();
  window.location.hash = "";
  fetchedOrigins.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin);
      fetchedOrigins.push(url.origin);
      return fetcher(url, init);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  window.localStorage.clear();
});

async function renderApp() {
  const { default: App } = await import("./App");
  render(<App />);
}

const offline: Fetcher = () => {
  throw new TypeError("Failed to fetch");
};

describe("API offline in the browser", () => {
  it("shows the same-origin release endpoint and retries with relative requests", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "");
    fetcher = offline;
    const user = userEvent.setup();
    await renderApp();

    const origin = "http://localhost:18763";
    expect(window.location.origin).toBe(origin);
    const banner = await screen.findByText("接続できません", { selector: "strong" });
    const status = banner.closest("p") as HTMLElement;
    expect(within(status).getByText(`接続先 ${origin} ・ 最終確認`, { exact: false })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([input]) => input === "/health")).toBe(true);

    const healthCalls = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith("/health"));
    const before = healthCalls().length;
    fetcher = onlineResponse;
    await user.click(within(status).getByRole("button", { name: "再試行" }));
    await waitFor(() =>
      expect(screen.queryByText("接続できません", { selector: "strong" })).toBeNull(),
    );
    expect(healthCalls().length).toBeGreaterThan(before);
    expect(healthCalls().every(([input]) => input === "/health")).toBe(true);
  });

  it("shows the same-origin release endpoint in Setup", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "");
    fetcher = offline;
    const user = userEvent.setup();
    await renderApp();

    await user.click(await screen.findByRole("button", { name: "接続先を見る" }));
    const panel = await screen.findByRole("region", { name: "API への接続" });
    expect(within(panel).getByText("http://localhost:18763", { selector: "code" })).toBeTruthy();
  });

  it("keeps the start_studio.sh hint, shows the endpoint, and recovers on retry", async () => {
    fetcher = offline;
    const user = userEvent.setup();
    await renderApp();

    const banner = await screen.findByText("接続できません", { selector: "strong" });
    const status = banner.closest("p") as HTMLElement;
    expect(within(status).getByText(/\.\/scripts\/start_studio\.sh/)).toBeTruthy();
    expect(within(status).getByText(/接続先 http:\/\/127\.0\.0\.1:8000 ・ 最終確認/)).toBeTruthy();

    // The API comes up later: one retry brings the studio back.
    fetcher = onlineResponse;
    await user.click(within(status).getByRole("button", { name: "再試行" }));
    await waitFor(() =>
      expect(screen.queryByText("接続できません", { selector: "strong" })).toBeNull(),
    );
  });

  it("explains on the setup screen that the browser endpoint is fixed at build time", async () => {
    // setup.sh writes apps/web/.env; this test is about the built-in default.
    vi.stubEnv("VITE_API_BASE_URL", undefined);
    fetcher = offline;
    const user = userEvent.setup();
    await renderApp();

    await user.click(await screen.findByRole("button", { name: "接続先を見る" }));
    const panel = await screen.findByRole("region", { name: "API への接続" });
    expect(within(panel).getByText("http://127.0.0.1:8000")).toBeTruthy();
    expect(within(panel).getByText("既定値")).toBeTruthy();
    expect(within(panel).getByText(/VITE_API_BASE_URL/)).toBeTruthy();
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });
});

describe("API offline in the desktop app", () => {
  let saved: string | null;
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    saved = null;
    const describe = () => ({
      endpoint: saved ?? "http://127.0.0.1:8000",
      source: saved ? "saved" : "default",
      savedUrl: saved,
      isLoopback: true,
      settingsPath: "/config/backend.json",
    });
    invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === "get_backend_endpoint") {
        return describe().endpoint;
      }
      if (command === "get_backend_connection") {
        return describe();
      }
      if (command === "save_backend_url") {
        saved = (args?.url as string | null) ?? null;
        return describe();
      }
      throw new Error(`unexpected command ${command}`);
    });
    window.__TAURI_INTERNALS__ = { invoke: invoke as never };
  });

  it("never points desktop users at start_studio.sh", async () => {
    fetcher = offline;
    await renderApp();

    const banner = await screen.findByText("接続できません", { selector: "strong" });
    const status = banner.closest("p") as HTMLElement;
    expect(within(status).getByText(/Studio フォルダの場所が分かるときだけ API を自動で起動します/)).toBeTruthy();
    expect(within(status).getByRole("button", { name: "接続先を設定" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("start_studio.sh");
  });

  it("tests, saves, and switches to a new endpoint without restarting", async () => {
    // Nothing on 8000; an API is up on 8123.
    fetcher = (url) => (url.port === "8123" ? onlineResponse(url) : offline(url));
    const user = userEvent.setup();
    await renderApp();

    await user.click(await screen.findByRole("button", { name: "接続先を設定" }));
    const panel = await screen.findByRole("region", { name: "API への接続" });
    expect(within(panel).getByText("接続できません")).toBeTruthy();

    const input = within(panel).getByRole("textbox", { name: "接続先の URL" });
    await user.clear(input);
    await user.type(input, "127.0.0.1:8123/api");
    await user.click(within(panel).getByRole("button", { name: "保存して接続" }));
    expect(await within(panel).findByRole("alert")).toHaveProperty(
      "textContent",
      "パスや ? # を付けず、http://ホスト:ポート の形で入力してください。",
    );
    expect(invoke).not.toHaveBeenCalledWith("save_backend_url", expect.anything());

    await user.clear(input);
    await user.type(input, "127.0.0.1:8123");
    await user.click(within(panel).getByRole("button", { name: "接続テスト" }));
    expect(
      await within(panel).findByText("http://127.0.0.1:8123 の API に接続できました。"),
    ).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "保存して接続" }));
    expect(invoke).toHaveBeenCalledWith("save_backend_url", { url: "http://127.0.0.1:8123" });
    await waitFor(() => expect(within(panel).getByText("接続しています")).toBeTruthy());
    expect(within(panel).getByText("このアプリで保存した接続先")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "保存した接続先を消す" })).toBeTruthy();
    // After the save, the studio's own requests go to the new backend.
    const afterSave = fetchedOrigins.lastIndexOf("http://127.0.0.1:8123");
    expect(afterSave).toBeGreaterThanOrEqual(0);
    expect(fetchedOrigins[fetchedOrigins.length - 1]).toBe("http://127.0.0.1:8123");
  });
});
