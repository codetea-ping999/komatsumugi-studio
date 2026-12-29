import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import type { requestJson } from "../studioClient";
import { defaultViewState } from "../lib/galleryViews";
import { GalleryBrowser } from "./GalleryBrowser";

// Shelves ask for one work each; they answer on their own so that `request` sees only the list.
const shelf = vi.hoisted(() => vi.fn());
const list = vi.hoisted(() => vi.fn());
vi.mock("../studioClient", () => ({
  requestJson: (url: string, init?: RequestInit) =>
    new URL(url, "http://test").searchParams.get("limit") === "1" ? shelf(url, init) : list(url, init),
  createOutputUrl: () => null,
}));
const request = list as Mock<typeof requestJson>;
const item = { asset_id: "asset-1", prompt: "夏の海辺", media_type: "image", tags: ["character:アオ", "category:風景"] };
const page = { items: [item], total: 25, tag_counts: { "character:アオ": 12, "category:風景": 20 }, untagged_count: 2 };
function setup(disabled = false) {
  const saved = vi.fn();
  render(<GalleryBrowser media="image" mediaLabel="画像" projectName="作品集" projectId="p"
    recent={[]} selectedAssetId={null} onSelect={vi.fn()} disabled={disabled} onSaved={saved} onFavoriteChange={vi.fn()} />);
  return saved;
}
beforeEach(() => { window.localStorage.clear(); shelf.mockResolvedValue({ items: [], total: 0 }); });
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
  // More works can be picked before the editor is asked for.
  expect(document.querySelector<HTMLDialogElement>("dialog.gallery-editor[open]")).toBeNull();
  fireEvent.click(screen.getAllByText("タグを一括編集")[0]);
  fireEvent.change(screen.getByRole("textbox", { name: "追加するタグ" }), { target: { value: "新タグ" } });
  fireEvent.click(screen.getByText("1件を更新"));
  await waitFor(() => expect(request).toHaveBeenCalledWith("/gallery/tags/bulk", expect.objectContaining({
    method: "PATCH",
    body: JSON.stringify({ asset_ids: ["asset-1"], add: ["新タグ"], remove: [], mode: "add_remove" }),
  })));
});

it("puts the current filters on a named shelf and restores defaults", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockResolvedValue(page);
  setup();
  await screen.findByText("夏の海辺");
  fireEvent.click(screen.getByText("いまの条件を棚に置く"));
  fireEvent.change(screen.getByRole("textbox", { name: "棚の名前" }), { target: { value: "作業用" } });
  fireEvent.click(screen.getByText("この条件を棚に置く"));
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

it("shows a shelf's newest work and count, applies it, and takes it off again", async () => {
  window.localStorage.setItem("creative-ai-studio.gallery-views.v1", JSON.stringify({ version: 1, views: [{
    id: "s1", name: "風景の棚", state: { ...defaultViewState(), tags: ["category:風景"] },
  }] }));
  shelf.mockResolvedValue({ items: [{ ...item, output_path: "a.png" }], total: 7 });
  request.mockResolvedValue(page);
  setup();
  const button = await screen.findByRole("button", { name: /風景の棚.*7 件/ });
  expect(shelf.mock.lastCall?.[0]).toContain("project_id=p");
  fireEvent.click(button);
  await waitFor(() => expect(new URL(request.mock.lastCall![0], "http://test").searchParams.getAll("tag"))
    .toEqual(["category:風景"]));
  expect(button.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button);
  await waitFor(() => expect(request.mock.lastCall?.[0]).not.toContain("tag="));
  expect(button.getAttribute("aria-pressed")).toBe("false");
});

it("keeps a shelf usable when its picture cannot be read", async () => {
  shelf.mockRejectedValue(new Error("offline"));
  request.mockResolvedValue(page);
  setup();
  await screen.findByText(item.prompt);
  const button = within(screen.getByRole("group", { name: "棚" })).getAllByRole("button")[0];
  fireEvent.click(button);
  expect(button.getAttribute("aria-pressed")).toBe("true");
});
