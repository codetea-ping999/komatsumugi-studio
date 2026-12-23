import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestJson } from "../studioClient";
import { GalleryImageToVideoPanel } from "./GalleryImageToVideoPanel";

vi.mock("../studioClient", () => ({ requestJson: vi.fn() }));
const request = vi.mocked(requestJson);

const model = {
  id: "cogvideox-i2v",
  display_name: "CogVideoX",
  task_type: "image-to-video",
  is_available: true,
};

afterEach(() => {
  cleanup();
  request.mockReset();
});

describe("GalleryImageToVideoPanel", () => {
  it("ignores available text models and reports an unavailable real I2V model", async () => {
    request.mockResolvedValueOnce({ models: [
      { ...model, id: "storyboard", task_type: "text-to-video" },
      { ...model, id: "untyped", task_type: undefined },
      { ...model, is_available: false, availability_message: "Requires CUDA." },
    ] });
    const accepted = vi.fn();
    render(<GalleryImageToVideoPanel assetId="asset1" projectId={null} onJobAccepted={accepted} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "利用できる動画モデルを確認" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Requires CUDA.");
    expect(screen.queryByRole("button", { name: "この画像を動画にする" })).toBeNull();
    expect(request).toHaveBeenCalledExactlyOnceWith("/models?media_type=video");
    expect(accepted).not.toHaveBeenCalled();
  });

  it("only submits a nonempty motion prompt, using the source ID and its project", async () => {
    request.mockResolvedValueOnce({ models: [model] });
    request.mockResolvedValueOnce({ job_id: "video1", status: "queued" });
    const accepted = vi.fn();
    render(<GalleryImageToVideoPanel assetId="asset1" projectId="project1" onJobAccepted={accepted} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "利用できる動画モデルを確認" }));
    const generate = await screen.findByRole("button", { name: "この画像を動画にする" });
    expect(generate).toBeDisabled();
    expect(request).toHaveBeenCalledTimes(1);
    await user.type(screen.getByRole("textbox", { name: "動きの指示" }), "  Hair sways slowly. ");
    await user.click(generate);
    expect(request).toHaveBeenLastCalledWith("/generate/image-to-video", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_asset_id: "asset1",
        project_id: "project1",
        model_id: "cogvideox-i2v",
        prompt: "Hair sways slowly.",
      }),
    });
    expect(accepted).toHaveBeenCalledExactlyOnceWith("video1");
    expect(generate).toBeDisabled();
  });

  it("does not claim acceptance when the request fails or returns no job ID", async () => {
    request.mockResolvedValueOnce({ models: [model] });
    request.mockRejectedValueOnce(new Error("Model no longer available"));
    request.mockResolvedValueOnce({});
    const accepted = vi.fn();
    render(<GalleryImageToVideoPanel assetId="asset1" projectId={null} onJobAccepted={accepted} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "利用できる動画モデルを確認" }));
    await user.type(await screen.findByRole("textbox", { name: "動きの指示" }), "Gentle movement.");
    const generate = screen.getByRole("button", { name: "この画像を動画にする" });
    await user.click(generate);
    expect(await screen.findByRole("alert")).toHaveTextContent("Model no longer available");
    await user.click(generate);
    expect(await screen.findByRole("alert")).toHaveTextContent("動画のジョブ番号を確認できませんでした");
    expect(accepted).not.toHaveBeenCalled();
    expect(JSON.parse(request.mock.lastCall?.[1]?.body as string)).not.toHaveProperty("project_id");
  });
});
