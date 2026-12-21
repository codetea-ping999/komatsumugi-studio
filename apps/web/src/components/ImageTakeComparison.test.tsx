import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GalleryAssetDetailResponse } from "../studio";
import { createOutputUrl, requestJson } from "../studioClient";
import { ImageTakeComparison } from "./ImageTakeComparison";

vi.mock("../studioClient", () => ({ createOutputUrl: vi.fn(), requestJson: vi.fn() }));
const asset = (id: string, model: string, seed: number | null) => ({
  asset_id: id, media_type: "image", model_id: model, seed, preview_path: `outputs/${id}.png`,
}) as GalleryAssetDetailResponse;
const newTake = asset("child", "NoobAI", 42);

afterEach(() => { cleanup(); vi.resetAllMocks(); });

function openComparison() {
  const disclosure = screen.getByText("元の作品と見比べる").closest("details")!;
  disclosure.open = true;
  fireEvent(disclosure, new Event("toggle"));
}

it("loads the parent on demand and compares both recorded models and seeds", async () => {
  vi.mocked(createOutputUrl).mockImplementation(path => path ? `/${path}` : null);
  vi.mocked(requestJson).mockResolvedValue(asset("original", "SDXL", 42));
  render(<ImageTakeComparison detail={newTake} sourceId="original" />);
  expect(requestJson).not.toHaveBeenCalled();
  openComparison();
  const original = await screen.findByRole("figure", { name: "元の作品" });
  const child = screen.getByRole("figure", { name: "今回の別テイク" });
  expect(within(original).getByText("SDXL")).toBeTruthy();
  expect(within(child).getByText("NoobAI")).toBeTruthy();
  expect(within(original).getByText("42")).toBeTruthy();
  expect(within(child).getByText("42")).toBeTruthy();
  expect(vi.mocked(requestJson).mock.calls[0]?.[0]).toBe("/gallery/original");
});

it("handles an unavailable original without inventing an image", async () => {
  vi.mocked(requestJson).mockRejectedValue(new Error("not found"));
  render(<ImageTakeComparison detail={newTake} sourceId="missing" />);
  openComparison();
  expect(await screen.findByText("元の作品を開けませんでした。")).toBeTruthy();
  expect(screen.queryByRole("figure")).toBeNull();
});


it("uses the original's decimal seed and preserves zero from a legacy response", async () => {
  const exact = "9223372036854775807";
  vi.mocked(requestJson).mockResolvedValue({ ...asset("original", "SDXL", Number(exact)), seed_decimal: exact });
  render(<ImageTakeComparison detail={asset("child", "SDXL", 0)} sourceId="original" />);
  openComparison();
  expect(await screen.findByText(exact)).toBeTruthy();
  expect(screen.getByText("0")).toBeTruthy();
});

it("shows no recorded seed for null or an unsafe legacy number", async () => {
  vi.mocked(requestJson).mockResolvedValue(asset("original", "SDXL", 2 ** 53));
  render(<ImageTakeComparison detail={asset("child", "SDXL", null)} sourceId="original" />);
  openComparison();
  await screen.findByRole("figure", { name: "元の作品" });
  expect(screen.getAllByText("記録なし")).toHaveLength(2);
  expect(screen.queryByText(String(2 ** 53))).toBeNull();
});
