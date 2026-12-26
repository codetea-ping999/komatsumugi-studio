import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { requestJson } from "../studioClient";
import { GalleryBrowser } from "./GalleryBrowser";
import { TagManager } from "./TagManager";
import { defaultViewState, GALLERY_VIEWS_STORAGE_KEY, loadSavedViews } from "../lib/galleryViews";

vi.mock("../studioClient", () => ({ requestJson: vi.fn(), createOutputUrl: () => null }));
const request = vi.mocked(requestJson);
const item = { asset_id: "asset-1", prompt: "夏の海辺", media_type: "image", tags: ["character:アオ", "category:風景"] };
const page = { items: [item], total: 25, tag_counts: { "character:アオ": 12, "category:風景": 20 }, untagged_count: 2 };
function setup(disabled = false) {
  const saved = vi.fn();
  render(<GalleryBrowser media="image" mediaLabel="画像" projectName="作品集" projectId="p"
    recent={[]} selectedAssetId={null} onSelect={vi.fn()} disabled={disabled} onSaved={saved} />);
  return saved;
}
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("combines character and category across pages and resets to untagged", async () => {
  request.mockResolvedValue(page);
  setup();
  expect(screen.getByRole("status").textContent).toContain("読み込み中");
  fireEvent.click(await screen.findByText("次へ"));
  await screen.findByText("2 / 2");
  expect(request.mock.lastCall?.[0]).toContain("offset=24");
  for (const group of ["キャラクター", "カテゴリ"]) {
    fireEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button"));
  }
  await screen.findByText("1 / 2");
  const params = new URL(request.mock.lastCall![0], "http://test").searchParams;
  expect(params.getAll("tag")).toEqual(item.tags);
  expect(params.get("project_id")).toBe("p");
  request.mockResolvedValue({ ...page, total: 0, items: [] });
  fireEvent.click(screen.getAllByText(/未分類/)[0]);
  await screen.findByText("条件に合う作品がありません。");
  expect(request.mock.lastCall?.[0]).toContain("untagged=true");
  expect(request.mock.lastCall?.[0]).not.toContain("&tag=");
});

it("preserves edits after an error, removes cleared tags and refreshes after saving", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockResolvedValueOnce(page).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(item).mockResolvedValue(page);
  const saved = setup();
  fireEvent.click(await screen.findByText("タグを編集"));
  fireEvent.change(screen.getByRole("textbox", { name: "カテゴリ" }), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("自由タグ"), { target: { value: "夏、海, 夏" } });
  fireEvent.click(screen.getByText("タグを保存"));
  await screen.findByRole("alert");
  expect(screen.getByDisplayValue("夏、海, 夏")).toBeTruthy();
  fireEvent.click(screen.getByText("タグを保存"));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(item));
  expect(request).toHaveBeenCalledWith("/gallery/asset-1/tags", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ tags: ["character:アオ", "夏", "海"] }),
  }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
});

it("selects works and applies a bulk tag update", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockImplementation(async (url: string) => String(url).startsWith("/gallery/tags/bulk")
    ? { operation: "bulk", dry_run: false, affected_count: 1, updated_count: 1, affected_asset_ids: ["asset-1"] }
    : page);
  setup();
  await screen.findByText("夏の海辺");
  fireEvent.click(screen.getByText("選択して一括操作"));
  fireEvent.click(screen.getByRole("checkbox", { name: "夏の海辺 を選択" }));
  expect(screen.getByText("1 件選択中")).toBeTruthy();
  fireEvent.click(screen.getAllByText("タグを一括編集")[0]);
  fireEvent.change(screen.getByRole("textbox", { name: "追加するタグ" }), { target: { value: "新タグ" } });
  fireEvent.click(screen.getByText("1件を更新"));
  await waitFor(() => expect(request).toHaveBeenCalledWith("/gallery/tags/bulk", expect.objectContaining({
    method: "PATCH",
    body: JSON.stringify({ asset_ids: ["asset-1"], add: ["新タグ"], remove: [], mode: "add_remove" }),
  })));
});

it("saves the current filters as a named view and restores defaults", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.localStorage.clear();
  request.mockResolvedValue(page);
  setup();
  await screen.findByText("夏の海辺");
  fireEvent.click(screen.getAllByText("保存ビュー")[0]);
  fireEvent.change(screen.getByRole("textbox", { name: "ビュー名" }), { target: { value: "作業用" } });
  fireEvent.click(screen.getByText("この条件を保存"));
  const saved = window.localStorage.getItem("creative-ai-studio.gallery-views.v1");
  expect(saved).toContain("作業用");
  fireEvent.click(screen.getByText("すべての条件をクリア"));
  expect(window.localStorage).toBeTruthy();
});

it("allows retry and disables editing during asset operations", async () => {
  request.mockRejectedValueOnce(new Error()).mockResolvedValue(page);
  setup(true);
  fireEvent.click(await screen.findByText("再試行"));
  expect((await screen.findByText("タグを編集")).hasAttribute("disabled")).toBe(true);
});

it("opens a viewer, navigates by keyboard and follows tags to related works", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockResolvedValueOnce({ ...page, items: [item, {
    ...item, asset_id: "second", batch_label: "夜景案", project_name: "作品集",
    model_id: "local-sdxl", prompt: "夜の海\n遠くの灯台",
  }] })
    .mockResolvedValue({ ...page, related_counts: { "category:風景": 3 } });
  setup();
  fireEvent.click(await screen.findByText(item.prompt));
  const dialog = screen.getByRole("dialog");
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  expect(within(dialog).getByRole("heading", { name: "夜景案" })).toBeTruthy();
  expect(within(dialog).getByText("作品集")).toBeTruthy();
  const provenance = within(dialog).getByText("生成情報").closest("details");
  expect(provenance).toBeTruthy();
  provenance!.open = true;
  expect(within(dialog).getByText("local-sdxl")).toBeTruthy();
  expect(within(dialog).getByText("夜の海 遠くの灯台")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "キャラクター · アオ" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await screen.findByText("関連タグ")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "#アオ" })).toBeTruthy();
});

it("applies the search dialog only on submit", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockResolvedValue(page);
  setup();
  await screen.findByText(item.prompt);
  fireEvent.click(screen.getByRole("button", { name: "検索オプション" }));
  const modal = within(screen.getByRole("dialog"));
  fireEvent.change(modal.getByLabelText("キーワード"), { target: { value: "アオ" } });
  fireEvent.change(modal.getByLabelText("検索対象"), { target: { value: "exact" } });
  fireEvent.change(modal.getByLabelText("期間"), { target: { value: "7" } });
  fireEvent.change(modal.getByLabelText("並び順"), { target: { value: "oldest" } });
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(modal.getByText("検索する"));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const params = new URL(request.mock.lastCall![0], "http://test").searchParams;
  expect(Object.fromEntries(params)).toMatchObject({ q: "アオ", target: "exact", days: "7", order: "oldest" });
});

it.each(["rename", "merge"] as const)("requires a fresh %s preview after changing the target", async operation => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const done = vi.fn();
  const response = { operation, dry_run: true, affected_count: 1, updated_count: 0, affected_asset_ids: ["fixture-1"] };
  request.mockResolvedValueOnce(response).mockResolvedValueOnce({ ...response, affected_count: 2 })
    .mockResolvedValueOnce({ ...response, dry_run: false, affected_count: 2, updated_count: 2 });
  render(<TagManager counts={{ A: 1, D: 1 }} done={done} />);
  fireEvent.click(screen.getByRole("button", { name: "タグを管理" }));
  const modal = within(screen.getByRole("dialog"));
  fireEvent.change(modal.getByLabelText("操作"), { target: { value: operation } });
  fireEvent.click(modal.getByRole("checkbox", { name: /^A/ }));
  if (operation === "merge") fireEvent.click(modal.getByRole("checkbox", { name: /^D/ }));
  const target = modal.getByLabelText(operation === "rename" ? "変更後のタグ" : "統合先のタグ");
  const previewButton = modal.getByRole("button", { name: "影響を確認" });
  fireEvent.change(target, { target: { value: "B" } });
  fireEvent.click(previewButton);
  expect(target.hasAttribute("disabled")).toBe(true);
  expect(modal.getByRole("checkbox", { name: /^A/ }).hasAttribute("disabled")).toBe(true);
  await modal.findByRole("status");
  expect(modal.getByRole("button", { name: "1件を実行" }).hasAttribute("disabled")).toBe(false);

  fireEvent.change(target, { target: { value: "C" } });
  expect(modal.queryByRole("status")).toBeNull();
  const execute = modal.getByRole("button", { name: "0件を実行" });
  expect(execute.hasAttribute("disabled")).toBe(true);
  fireEvent.click(execute);
  expect(request).toHaveBeenCalledTimes(1);
  expect((modal.getByRole("checkbox", { name: /^A/ }) as HTMLInputElement).checked).toBe(true);
  if (operation === "merge") expect((modal.getByRole("checkbox", { name: /^D/ }) as HTMLInputElement).checked).toBe(true);
  expect(done).not.toHaveBeenCalled();

  fireEvent.click(previewButton);
  await modal.findByText("2件を実行");
  fireEvent.click(modal.getByRole("button", { name: "2件を実行" }));
  await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  const body = (target: string, dry_run: boolean) => operation === "rename"
    ? { old_tag: "A", new_tag: target, dry_run }
    : { source_tags: ["A", "D"], target_tag: target, dry_run };
  expect(request).toHaveBeenNthCalledWith(1, `/gallery/tags/${operation}`, expect.objectContaining({ body: JSON.stringify(body("B", true)) }));
  expect(request).toHaveBeenNthCalledWith(2, `/gallery/tags/${operation}`, expect.objectContaining({ body: JSON.stringify(body("C", true)) }));
  expect(request).toHaveBeenNthCalledWith(3, `/gallery/tags/${operation}`, expect.objectContaining({ body: JSON.stringify(body("C", false)) }));
});

it("does not reuse the previous confirmation when a new preview fails", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockResolvedValueOnce({ operation: "rename", dry_run: true, affected_count: 1, updated_count: 0, affected_asset_ids: ["fixture-1"] })
    .mockRejectedValueOnce(new Error("synthetic failure"));
  const done = vi.fn();
  render(<TagManager counts={{ A: 1 }} done={done} />);
  fireEvent.click(screen.getByRole("button", { name: "タグを管理" }));
  const modal = within(screen.getByRole("dialog"));
  fireEvent.click(modal.getByRole("checkbox", { name: /^A/ }));
  fireEvent.change(modal.getByLabelText("変更後のタグ"), { target: { value: "B" } });
  fireEvent.click(modal.getByRole("button", { name: "影響を確認" }));
  await modal.findByRole("status");
  fireEvent.click(modal.getByRole("button", { name: "影響を確認" }));
  await modal.findByRole("alert");
  expect(modal.queryByRole("status")).toBeNull();
  expect(modal.getByRole("button", { name: "0件を実行" }).hasAttribute("disabled")).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
  expect(done).not.toHaveBeenCalled();
});

function savedFixture(tags: string[]) {
  const primary = {
    id: "chosen", name: "作業ビュー", state: {
      ...defaultViewState(), tags, search: "fixture", projectId: "p", batch: "fixture-batch",
      options: { days: 7, order: "oldest", target: "prompt" }, group: "date" as const,
    },
  };
  const unaffected = { id: "other", name: "別ビュー", state: {
    ...defaultViewState(), projectId: "p-other", tags: ["unrelated"],
  } };
  window.localStorage.setItem(GALLERY_VIEWS_STORAGE_KEY, JSON.stringify({ version: 1, views: [primary, unaffected] }));
  return { primary, unaffected };
}

function browseCallsForTags(expected: string[]) {
  return request.mock.calls.some(([url]) => {
    if (!String(url).startsWith("/gallery/browse?")) return false;
    const params = new URL(url, "http://test").searchParams;
    return JSON.stringify(params.getAll("tag")) === JSON.stringify(expected) &&
      params.get("q") === "fixture" && params.get("batch_id") === "fixture-batch" &&
      params.get("project_id") === "p" && params.get("media_type") === "image" &&
      params.get("days") === "7" && params.get("order") === "oldest" &&
      params.get("target") === "prompt";
  });
}

async function openTagManagerForSavedView() {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  setup();
  await screen.findByText("夏の海辺");
  fireEvent.click(screen.getByRole("button", { name: /保存ビュー/ }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /作業ビュー/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "タグを管理" }));
  return within(screen.getByRole("dialog"));
}

it.each(["rename", "merge", "delete"] as const)("forwards saved and active filters on successful %s only", async operation => {
  window.localStorage.clear();
  const originalTags = operation === "merge" ? ["A", "D", "B"] : ["A", "D"];
  const expectedTags = operation === "delete" ? originalTags : ["B", ...(operation === "rename" ? ["D"] : [])];
  const { primary, unaffected } = savedFixture(originalTags);
  const before = window.localStorage.getItem(GALLERY_VIEWS_STORAGE_KEY);
  const mockPage = { ...page, total: 1, tag_counts: { A: 1, B: 2, D: 1 } };
  request.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("/gallery/tags/")) {
      const dry = JSON.parse(String(init?.body)).dry_run;
      return { operation, dry_run: dry, affected_count: 1, updated_count: dry ? 0 : 1,
        affected_asset_ids: ["asset-1"] };
    }
    return mockPage;
  });
  // Wait for the initial saved-view browse to settle before mutating tags.
  const modal = await openTagManagerForSavedView();
  await waitFor(() => expect(browseCallsForTags(originalTags)).toBe(true));
  fireEvent.change(modal.getByLabelText("操作"), { target: { value: operation } });
  fireEvent.click(modal.getByRole("checkbox", { name: /^A/ }));
  if (operation === "merge") fireEvent.click(modal.getByRole("checkbox", { name: /^D/ }));
  if (operation !== "delete") {
    fireEvent.change(modal.getByLabelText(operation === "rename" ? "変更後のタグ" : "統合先のタグ"),
      { target: { value: "B" } });
  }
  fireEvent.click(modal.getByRole("button", { name: "影響を確認" }));
  await modal.findByRole("status");
  expect(window.localStorage.getItem(GALLERY_VIEWS_STORAGE_KEY)).toBe(before);
  const beforeCommit = request.mock.calls.length;
  fireEvent.click(modal.getByRole("button", { name: "1件を実行" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => {
    expect(request.mock.calls.slice(beforeCommit).some(([url]) => String(url).startsWith("/gallery/browse?"))).toBe(true);
    expect(browseCallsForTags(expectedTags)).toBe(true);
  });
  const stored = loadSavedViews();
  expect(stored[0]).toMatchObject({ ...primary, state: {
    ...primary.state, tags: expectedTags, staleTags: operation === "delete" ? ["A"] : [],
  } });
  expect(stored[1]).toMatchObject(unaffected);
  if (operation === "delete") {
    expect(await screen.findByText("削除されたタグの条件を保持中: A")).toBeTruthy();
    // Opening a saved view shows the same warning; applying it never drops its filter.
    fireEvent.click(screen.getByRole("button", { name: /保存ビュー/ }));
    const savedDialog = within(screen.getByRole("dialog"));
    expect(savedDialog.getByRole("button", { name: /作業ビュー/ }).textContent)
      .toContain("削除されたタグの条件を保持中: A");
    fireEvent.click(savedDialog.getByRole("button", { name: /作業ビュー/ }));
    expect(screen.getByText("削除されたタグの条件を保持中: A")).toBeTruthy();
    expect(screen.getByRole("button", { name: "#A ×" })).toBeTruthy();
    // Only the user's explicit removal broadens the current query; saved view remains unchanged.
    fireEvent.click(screen.getByRole("button", { name: "#A ×" }));
    await waitFor(() => expect(browseCallsForTags(["D"])).toBe(true));
    expect(screen.queryByText("削除されたタグの条件を保持中: A")).toBeNull();
    expect(loadSavedViews()[0].state.tags).toEqual(originalTags);
  }
});

it.each(["failure", "no-op"] as const)("leaves saved and current filters untouched on %s", async scenario => {
  window.localStorage.clear();
  savedFixture(["A"]);
  const before = window.localStorage.getItem(GALLERY_VIEWS_STORAGE_KEY);
  const mockPage = { ...page, total: 1, tag_counts: { A: 1, B: 1 } };
  request.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("/gallery/tags/")) {
      const dry = JSON.parse(String(init?.body)).dry_run;
      if (!dry && scenario === "failure") throw new Error("synthetic commit failure");
      return { operation: "rename", dry_run: dry, affected_count: dry ? 1 : 0, updated_count: 0,
        affected_asset_ids: ["asset-1"] };
    }
    return mockPage;
  });
  const modal = await openTagManagerForSavedView();
  await waitFor(() => expect(browseCallsForTags(["A"])).toBe(true));
  fireEvent.click(modal.getByRole("checkbox", { name: /^A/ }));
  fireEvent.change(modal.getByLabelText("変更後のタグ"), { target: { value: "B" } });
  fireEvent.click(modal.getByRole("button", { name: "影響を確認" }));
  await modal.findByRole("status");
  fireEvent.click(modal.getByRole("button", { name: "1件を実行" }));
  if (scenario === "failure") await modal.findByRole("alert");
  else await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.localStorage.getItem(GALLERY_VIEWS_STORAGE_KEY)).toBe(before);
  expect(browseCallsForTags(["B"])).toBe(false);
});
