import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { requestJson } from "../studioClient";
import { GalleryBrowser } from "./GalleryBrowser";

vi.mock("../studioClient", () => ({ requestJson: vi.fn(), createOutputUrl: () => null }));
const request = vi.mocked(requestJson);
const item = { asset_id: "asset-1", prompt: "夏の海辺", media_type: "image", tags: ["character:アオ", "category:風景"] };
const page = { items: [item], total: 25, tag_counts: { "character:アオ": 12, "category:風景": 20 }, untagged_count: 2 };
function setup(disabled = false, onOpenWork = vi.fn()) {
  const saved = vi.fn();
  render(<GalleryBrowser media="image" mediaLabel="画像" projectName="作品集" projectId="p"
    recent={[]} selectedAssetId={null} onSelect={vi.fn()} disabled={disabled} onSaved={saved} onFavoriteChange={vi.fn()} onOpenWork={onOpenWork} />);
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

it("opens a picture as its own page with the works around it", async () => {
  request.mockResolvedValue({ ...page, items: [item, { ...item, asset_id: "second", prompt: "夜の海" }] });
  const open = vi.fn();
  setup(false, open);
  fireEvent.click(await screen.findByText("夜の海"));
  expect(open).toHaveBeenCalledWith("second", ["asset-1", "second"]);
});

it("closes a dialog from outside, but keeps typed tags", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockResolvedValue(page);
  setup();
  const pressOutside = () => {
    const dialog = screen.getByRole("dialog");
    fireEvent.pointerDown(dialog, { clientX: 5, clientY: 5 });
    fireEvent.click(dialog, { clientX: 5, clientY: 5 });
  };
  fireEvent.click(await screen.findByText("タグを編集"));
  // A drag that starts in a field and ends outside is not a press outside.
  fireEvent.pointerDown(screen.getByLabelText("自由タグ"));
  fireEvent.click(screen.getByRole("dialog"), { clientX: 5, clientY: 5 });
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("自由タグ"), { target: { value: "海" } });
  pressOutside();
  expect(screen.getByRole("alert").textContent).toContain("まだ保存していません");
  fireEvent.change(screen.getByLabelText("自由タグ"), { target: { value: "" } });
  pressOutside();
  expect(screen.queryByRole("dialog")).toBeNull();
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
