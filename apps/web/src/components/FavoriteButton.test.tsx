import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { requestJson } from "../studioClient";
import { FavoriteButton } from "./FavoriteButton";
import { GalleryBrowser } from "./GalleryBrowser";

vi.mock("../studioClient", () => ({ requestJson: vi.fn(), createOutputUrl: () => null }));
const request = vi.mocked(requestJson);
const item = { asset_id: "asset-1", prompt: "夏の海辺", batch_label: null, media_type: "image", tags: [], favorite: false };
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("fills the heart at once, saves it, and ignores a second press while saving", async () => {
  let finish: (value: unknown) => void = () => {};
  request.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const onChange = vi.fn();
  render(<FavoriteButton item={item} onChange={onChange} />);
  const heart = screen.getByRole("button", { name: "お気に入り" });
  fireEvent.click(heart);
  expect(heart.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(heart);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("/gallery/asset-1/favorite", expect.objectContaining({
    method: "PUT", body: JSON.stringify({ favorite: true }),
  }));
  finish({ ...item, favorite: true });
  await waitFor(() => expect(onChange).toHaveBeenCalledWith("asset-1", true));
});

it("puts the heart back and says so when saving fails", async () => {
  request.mockRejectedValue(new Error("offline"));
  const onChange = vi.fn();
  render(<FavoriteButton item={item} onChange={onChange} />);
  fireEvent.click(screen.getByRole("button"));
  expect((await screen.findByRole("alert")).textContent).toContain("保存できませんでした");
  expect(screen.getByRole("button").getAttribute("aria-pressed")).toBe("false");
  expect(onChange).not.toHaveBeenCalled();
});

it("likes a work from the library and narrows the list to favorites", async () => {
  let saved = false;
  request.mockImplementation(async (_path, init) => {
    if (init?.method === "PUT") { saved = true; return { ...item, favorite: true }; }
    return { items: [{ ...item, favorite: saved }], total: 1, tag_counts: {}, untagged_count: 1, favorite_count: Number(saved) };
  });
  const onFavoriteChange = vi.fn();
  render(<GalleryBrowser media="image" mediaLabel="画像" projectName={null} projectId="" recent={[]}
    selectedAssetId={null} onSelect={vi.fn()} disabled={false} onSaved={vi.fn()} onFavoriteChange={onFavoriteChange} onOpenWork={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "「夏の海辺」のお気に入り" }));
  await waitFor(() => expect(onFavoriteChange).toHaveBeenCalledWith("asset-1", true));
  const filter = await screen.findByRole("button", { name: "お気に入りのみ 1" });
  request.mockResolvedValue({ items: [], total: 0, tag_counts: {}, untagged_count: 0, favorite_count: 0 });
  fireEvent.click(filter);
  await screen.findByText(/お気に入りはまだありません/);
  expect(request.mock.lastCall?.[0]).toContain("favorite=true");
});
