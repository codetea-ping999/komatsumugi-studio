import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestJson } from "../studioClient";
import { WorkPage } from "./WorkPage";

vi.mock("../studioClient", () => ({
  requestJson: vi.fn(),
  createOutputUrl: (path: string | null) => path && `/${path}`,
}));
const request = vi.mocked(requestJson);
const work = {
  asset_id: "a", prompt: "夕焼けの港町", media_type: "image", output_path: "a.png", preview_path: "a.png",
  model_id: "default", metadata: { model_id: "sdxl" }, tags: ["character:アオ", "風景"], favorite: false,
};
const other = { ...work, asset_id: "b", prompt: "港の灯台", output_path: "b.png", preview_path: "b.png" };
const film = { ...other, asset_id: "c", prompt: "船の動画", media_type: "video", preview_path: null };
const model = {
  id: "sdxl", display_name: "SDXL Local", default_params: { width: 1024, height: 1024 }, tags: ["photo"],
  task_type: "text-to-image", is_available: true, is_default: true,
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockImplementation(async (url: string) =>
    url.includes("/related") ? [{ item: other, reason: "character" }]
      : url.startsWith("/gallery/browse") ? { items: [work, film], total: 2, tag_counts: {} }
      : url.startsWith("/models") ? { models: [model] }
      : url === "/gallery/b" ? other : work);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

function setup(workId = "a") {
  const props = {
    siblings: ["a", "b"], open: vi.fn(), close: vi.fn(), inspect: vi.fn(),
    onFavoriteChange: vi.fn(), onSaved: vi.fn(), disabled: false,
  };
  render(<WorkPage workId={workId} {...props} />);
  return props;
}

it("shows a work with a way back, neighbors and related works", async () => {
  const props = setup();
  expect(await screen.findByRole("heading", { name: "夕焼けの港町" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /港の灯台.*同じキャラクター/ }));
  expect(props.open).toHaveBeenCalledWith("b");
  expect(screen.getByRole("button", { name: "前の作品" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "次の作品" }));
  expect(props.open).toHaveBeenLastCalledWith("b", { replace: true });
  fireEvent.click(screen.getByRole("button", { name: /一覧に戻る/ }));
  expect(props.close).toHaveBeenCalled();
});

it("lists works of every kind for a tag and narrows them to one kind", async () => {
  setup();
  fireEvent.click((await screen.findAllByRole("button", { name: "#アオ" }))[0]);
  expect(await screen.findByRole("heading", { name: "#アオ" })).toBeTruthy();
  expect(await screen.findByText("船の動画")).toBeTruthy();
  const url = () => new URL(request.mock.lastCall![0], "http://test").searchParams;
  expect(url().get("tag")).toBe("character:アオ");
  expect(url().has("media_type")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "動画" }));
  await waitFor(() => expect(url().get("media_type")).toBe("video"));
});

it("explains the model that ran and leads to its works", async () => {
  setup();
  fireEvent.click(await screen.findByRole("button", { name: /^sdxl/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByRole("heading", { name: "SDXL Local" })).toBeTruthy();
  expect(dialog.getByText("1024 × 1024")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "このモデルの作品を見る" }));
  await waitFor(() => expect(request.mock.lastCall?.[0]).toContain("target=model&q=sdxl"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("fills the window with the picture and closes from beside it", async () => {
  const props = setup();
  fireEvent.click(await screen.findByRole("button", { name: "画像を大きく表示" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  expect(props.open).toHaveBeenCalledWith("b", { replace: true });
  const picture = within(dialog).getByRole("img");
  fireEvent.click(picture);
  expect(within(dialog).getByRole("button", { name: "全体を表示" })).toBeTruthy();
  fireEvent.click(picture.parentElement!);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("copies the prompt, and offers the text when copying is blocked", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  setup();
  const button = await screen.findByRole("button", { name: "プロンプトをコピー" });
  fireEvent.click(button);
  expect(await screen.findByText("✓ コピーしました")).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith("夕焼けの港町");
  writeText.mockRejectedValue(new Error());
  fireEvent.click(button);
  expect(await screen.findByDisplayValue("夕焼けの港町")).toBeTruthy();
  vi.unstubAllGlobals();
});

it("offers a retry when the work cannot be opened", async () => {
  request.mockRejectedValueOnce(new Error());
  setup();
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  expect(await screen.findByRole("heading", { name: "夕焼けの港町" })).toBeTruthy();
});
