import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { en } from "../i18n/en";
import {
  studioErrorText,
  type ImportPlan,
  type StudioInfo,
  type StudioTask,
  type StudioTransferClient,
} from "../lib/studioTransfer";
import { ApiError } from "../studioClient";
import { StudioManagePanel } from "./StudioManagePanel";

const info: StudioInfo = {
  version: "1.1.0",
  folder: "/studio",
  is_git_checkout: false,
  update_command: "cd /studio && update",
  uninstall_command: "cd /studio && uninstall",
};

const plan: ImportPlan = {
  folder: "/old",
  version: "1.0.0",
  works: 5,
  new_works: 3,
  projects: 1,
  stories: 0,
  loras: 0,
  unfinished_jobs: 0,
  unsafe_records: 2,
  missing_files: 0,
  copy_bytes: 1024 ** 3,
  free_bytes: 50 * 1024 ** 3,
  models: [{ model_id: "ssd-1b", display_name: "SSD-1B", size_bytes: 4 * 1024 ** 3 }],
  settings_carried: ["VOICEVOX_URL"],
  settings_kept: [],
  settings_skipped: ["API_HOST"],
};

function task(overrides: Partial<StudioTask> = {}): StudioTask {
  return {
    id: "t1",
    kind: "import",
    status: "running",
    step: "files",
    done: 1,
    total: 4,
    error_code: null,
    message: "",
    result: {},
    ...overrides,
  };
}

function fakeClient(overrides: Partial<StudioTransferClient> = {}): StudioTransferClient {
  return {
    info: vi.fn(async () => info),
    checkUpdate: vi.fn(async () => ({
      current: "1.1.0",
      latest: "1.2.0",
      is_newer: true,
      page_url: "https://example.com/release",
    })),
    pickFolder: vi.fn(async () => "/old"),
    inspect: vi.fn(async () => plan),
    startImport: vi.fn(async () => task()),
    startPack: vi.fn(async () => task({ kind: "pack" })),
    task: vi.fn(async () => null),
    cancel: vi.fn(async () => null),
    ...overrides,
  };
}

function show(client: StudioTransferClient, onImported = vi.fn()) {
  render(<StudioManagePanel client={client} apiReachable onImported={onImported} />);
  return onImported;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("StudioManagePanel", () => {
  it("stays hidden when the API is on another computer", async () => {
    const client = fakeClient({ info: vi.fn(async () => Promise.reject(new Error("403"))) });
    show(client);
    await waitFor(() => expect(client.info).toHaveBeenCalled());
    expect(screen.queryByRole("heading", { name: "新しい版に更新" })).toBeNull();
  });

  it("contacts GitHub only when asked, and then shows the command", async () => {
    const client = fakeClient();
    show(client);
    const button = await screen.findByRole("button", { name: "新しい版を確認" });
    expect(client.checkUpdate).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(await screen.findByText(/新しい版 v1\.2\.0 があります/)).toBeTruthy();
    expect(screen.getByText("cd /studio && update")).toBeTruthy();
  });

  it("tells a git checkout to use git pull and never offers its commands", async () => {
    show(fakeClient({ info: vi.fn(async () => ({ ...info, is_git_checkout: true })) }));
    fireEvent.click(await screen.findByRole("button", { name: "新しい版を確認" }));
    expect(await screen.findByText(/git pull/)).toBeTruthy();
    expect(screen.queryByText(/cd \/studio/)).toBeNull();
  });

  it("shows what would be added before importing, then reports the result", async () => {
    const done = task({
      status: "done",
      result: { works_added: 3, settings_applied: ["VOICEVOX_URL"], models_added: ["SSD-1B Local"], models_failed: [] },
    });
    const poll = vi.fn<() => Promise<StudioTask | null>>().mockResolvedValueOnce(null);
    poll.mockResolvedValue(done);
    const client = fakeClient({ task: poll });
    const onImported = show(client);
    fireEvent.click(await screen.findByRole("button", { name: "フォルダを選ぶ…" }));
    expect(await screen.findByText(/作品 5 件（まだ無いもの 3 件）/)).toBeTruthy();
    expect(screen.getByText(/取り込めない記録 2 件/)).toBeTruthy();
    expect(client.startImport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /モデルもコピーする/ }));
    fireEvent.click(screen.getByRole("button", { name: "取り込む" }));
    await waitFor(() =>
      expect(client.startImport).toHaveBeenCalledWith("/old", { settings: true, models: true }),
    );
    expect(await screen.findByRole("progressbar")).toBeTruthy();
    expect(await screen.findByText("作品 3 件を取り込みました。", undefined, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText("コピーしたモデル: SSD-1B Local")).toBeTruthy();
    expect(screen.getByText(/起動し直すと使われます/)).toBeTruthy();
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it("shows the way to go, and which button comes next", async () => {
    show(fakeClient({ pickFolder: vi.fn(async () => "/Volumes/USB") }));
    expect(await screen.findByRole("img", { name: "前の PC → USB メモリ → この PC (いまここ)" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "この PC (いまここ) → USB メモリ → 別の PC" })).toBeTruthy();
    const make = screen.getByRole("button", { name: "引っ越し用フォルダを作る" });
    expect(make.className).toBe("secondary-button");
    fireEvent.click(screen.getByRole("button", { name: "場所を選ぶ…" }));
    await waitFor(() => expect(make.className).toBe("primary-button"));
    expect(screen.getByRole("button", { name: "場所を選ぶ…" }).className).toBe("secondary-button");
  });

  it("has English for the guides", async () => {
    show(fakeClient());
    await screen.findByRole("button", { name: "場所を選ぶ…" });
    const texts = [...document.querySelectorAll(".move-guide h4, .move-guide li, .move-guide__stop > span")].map(
      (item) => item.textContent ?? "",
    );
    expect(texts.length).toBeGreaterThan(15);
    expect(texts.filter((text) => !(text in en))).toEqual([]);
  });

  it("forgets the plan when the folder is edited", async () => {
    show(fakeClient());
    fireEvent.click(await screen.findByRole("button", { name: "フォルダを選ぶ…" }));
    await screen.findByRole("button", { name: "取り込む" });
    fireEvent.change(screen.getByLabelText("取り込み元のフォルダ"), { target: { value: "/other" } });
    expect(screen.queryByRole("button", { name: "取り込む" })).toBeNull();
  });

  it("explains a refusal in words", async () => {
    show(
      fakeClient({
        inspect: vi.fn(async () => Promise.reject(new ApiError("in use", 409, "source_running"))),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "フォルダを選ぶ…" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/取り込み元の Studio が動いています/);
  });

  it("picks up a copy that was already running, and can stop it", async () => {
    vi.useFakeTimers();
    const poll = vi.fn<() => Promise<StudioTask | null>>().mockResolvedValue(task({ kind: "pack" }));
    const client = fakeClient({ task: poll });
    show(client);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("25%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "中止" }));
    expect(client.cancel).toHaveBeenCalled();
    poll.mockResolvedValue(task({ kind: "pack", status: "cancelled" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(/中止しました/)).toBeTruthy();
  });

  it("has an English entry for every error", () => {
    expect(Object.values(studioErrorText).filter((text) => !(text in en))).toEqual([]);
  });
});
