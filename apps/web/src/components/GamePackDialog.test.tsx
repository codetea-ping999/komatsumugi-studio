import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestJson } from "../studioClient";
import { GamePackDialog } from "./GamePackDialog";

vi.mock("../studioClient", () => ({
  requestJson: vi.fn(),
  createOutputUrl: (path?: string) => path ? `/outputs/${path}` : null,
  activeRuntimeName: () => "browser",
}));
const request = vi.mocked(requestJson);
const packed = {
  pack_path: "exports/game/a.zip", asset_count: 2, file_count: 5, size_bytes: 3 * 1024 * 1024,
  skipped: [{ asset_id: "m", title: "海の動画", format: "mp4", reason: "unsupported_format" }],
  non_commercial: ["戦いの曲"], unknown_terms: [],
};

function setup(props: Partial<Parameters<typeof GamePackDialog>[0]> = {}) {
  const done = vi.fn();
  render(<GamePackDialog assetIds={[]} projectId="p" projectName="冒険" done={done} {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "ゲーム用に書き出す" }));
  return done;
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("packs the whole project and shows the file, the licence warning and what was left out", async () => {
  request.mockResolvedValue(packed);
  const done = setup();
  expect(screen.getByLabelText<HTMLInputElement>("まとめの名前（任意）").value).toBe("冒険");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "godot" } });
  fireEvent.click(screen.getByRole("button", { name: "書き出す" }));
  await screen.findByText("✓ 2 件をまとめました（3.0 MB）");
  expect(JSON.parse(request.mock.lastCall![1]!.body as string)).toEqual({
    engine: "godot", name: "冒険", project_id: "p",
  });
  expect(screen.getByText("! 商用利用できないモデルの作品が 1 件あります")).toBeTruthy();
  expect(screen.getByText("海の動画: このエンジンは MP4 を読めません")).toBeTruthy();
  expect(screen.getByRole("link", { name: "ZIP をダウンロード" }).getAttribute("href"))
    .toBe("/outputs/exports/game/a.zip");
  expect(done).toHaveBeenCalledOnce();
});

it("prefers the selection over the project", async () => {
  request.mockResolvedValue(packed);
  setup({ assetIds: ["a", "b"] });
  screen.getByText("選んだ 2 件を、1 つの ZIP にまとめます。");
  fireEvent.click(screen.getByRole("button", { name: "書き出す" }));
  await screen.findByText(/✓/);
  expect(JSON.parse(request.mock.lastCall![1]!.body as string).asset_ids).toEqual(["a", "b"]);
});

it("explains what to choose when there is nothing to pack", () => {
  setup({ projectId: "", projectName: null });
  expect(screen.getByText(/画面上部でプロジェクトを選ぶか/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "書き出す" })).toBeNull();
});

it("tells an empty pack apart from a failure", async () => {
  request.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "game_pack_empty" }))
    .mockRejectedValueOnce(new Error("boom"));
  setup();
  fireEvent.click(screen.getByRole("button", { name: "書き出す" }));
  expect((await screen.findByRole("alert")).textContent).toContain("使える作品がありませんでした");
  fireEvent.click(screen.getByRole("button", { name: "書き出す" }));
  await screen.findByText(/もう一度お試しください/);
});
