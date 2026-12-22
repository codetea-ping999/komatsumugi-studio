import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { StagePreview } from "./MediaPreview";
import { mountReviewLight } from "../lib/reviewLight";

vi.mock("../lib/reviewLight", () => ({ mountReviewLight: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("keeps the same native player and source as the comparison is toggled with the keyboard", async () => {
  vi.mocked(mountReviewLight).mockReturnValue({ draw: () => true, dispose: vi.fn() });
  const user = userEvent.setup();
  const { container } = render(<StagePreview mediaType="video" outputPath="outputs/videos/preview.mp4" title="Review" subtitle="" />);
  const video = container.querySelector("video")!;
  const button = screen.getByRole("button", { name: "光の比較" });
  const original = video.getAttribute("src");
  expect(video.controls).toBe(true);
  expect(container.querySelector("canvas")).toBeNull();
  expect(mountReviewLight).not.toHaveBeenCalled();
  video.currentTime = 2; video.volume = .4;
  fireEvent.playing(video);
  expect(screen.getByTestId("review-phase").textContent).toBe("再生中");
  button.focus();
  await user.keyboard("{Enter}");
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector("canvas")?.getAttribute("aria-hidden")).toBe("true");
  await user.keyboard(" ");
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(document.activeElement).toBe(button);
  expect(container.querySelector("video")).toBe(video);
  expect(video.getAttribute("src")).toBe(original);
  expect([video.currentTime, video.volume]).toEqual([2, .4]);
  fireEvent.pause(video);
  expect(screen.getByTestId("review-phase").textContent).toBe("一時停止");
});

it("degrades to the original player when an optical context cannot be created", async () => {
  vi.mocked(mountReviewLight).mockReturnValue(null);
  const { container } = render(<StagePreview mediaType="video" outputPath="outputs/videos/preview.mp4" title="Review" subtitle="" />);
  const video = container.querySelector("video");
  const button = screen.getByRole("button", { name: "光の比較" });
  await userEvent.setup().click(button);
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("この端末では光の比較を使えません。元の動画を表示しています。")).toBeTruthy();
  expect(container.querySelector("video")).toBe(video);
  expect(container.querySelector("canvas")).toBeNull();
});
