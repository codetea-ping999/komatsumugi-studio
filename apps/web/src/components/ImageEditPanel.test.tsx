import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GalleryAssetDetailResponse, JobResponse } from "../studio";
import { ImageEditPanel } from "./ImageEditPanel";
import type { ModelOption } from "./promptFormTypes";

const { requestJson } = vi.hoisted(() => ({ requestJson: vi.fn() }));
vi.mock("../studioClient", () => ({
  requestJson,
  createOutputUrl: (path: string) => path,
}));

const source = {
  asset_id: "fixture",
  project_id: "project-1",
  media_type: "image",
} as GalleryAssetDetailResponse;
const editor: ModelOption = {
  id: "editor",
  displayName: "Local Image Editor",
  tags: [],
  defaultParams: {},
  isAvailable: true,
  isDefault: true,
  runtimeStatus: "ready",
  availabilityMessage: "",
  supportsImageEdit: true,
};
const inactive = { ...editor, id: "unready", displayName: "Unready Editor", isAvailable: false };
const text = { ...editor, id: "txt", displayName: "Text Only", supportsImageEdit: false };
const failedJob = {
  id: "job_f5",
  status: "failed",
  error_message: "Model failed safely.",
} as JobResponse;

afterEach(() => { cleanup(); requestJson.mockReset(); window.sessionStorage.clear(); });

describe("image edit workflow", () => {
  it("queues exactly one saved reference and reports the resulting error", async () => {
    requestJson.mockImplementation(async (path: string) => path === "/generate/image/edit"
      ? { job_id: "job_f5", status: "queued" } : failedJob);
    render(<ImageEditPanel source={source} projectId={null} models={[inactive, text, editor]} onCompleted={vi.fn()} />);
    fireEvent.click(screen.getByText('画像と文章で編集'));
    const list = within(screen.getByLabelText("画像編集モデル"));
    expect(list.getByRole("option", { name: "Local Image Editor" })).toBeTruthy();
    expect(list.queryByRole("option", { name: "Text Only" })).toBeNull();
    expect(list.queryByRole("option", { name: "Unready Editor" })).toBeNull();
    fireEvent.change(screen.getByLabelText("変えたい点"), { target: { value: " Change the sky. " } });
    fireEvent.click(screen.getByRole("button", { name: "画像から別テイクを作る" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toBe("Model failed safely.");
    const submits = requestJson.mock.calls.filter(([path]) => path === "/generate/image/edit");
    expect(submits).toHaveLength(1);
    expect(JSON.parse(submits[0][1].body)).toEqual({
      asset_id: "fixture", prompt: "Change the sky.", model_id: "editor", project_id: "project-1",
    });
  });

  it("uses an explicitly chosen local file instead of the selected gallery asset", async () => {
    requestJson.mockImplementation(async (path: string) => path === "/generate/image/edit"
      ? { job_id: "job_f5", status: "queued" } : failedJob);
    render(<ImageEditPanel source={source} projectId="project-2" models={[editor]} onCompleted={vi.fn()} />);
    fireEvent.click(screen.getByText("画像と文章で編集"));
    const file = new File(["fixture"], "sample.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("端末の画像を選ぶ（任意）"), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText("変えたい点"), { target: { value: "Change the sky." } });
    fireEvent.click(screen.getByRole("button", { name: "画像から別テイクを作る" }));
    await screen.findByRole("alert");
    const submits = requestJson.mock.calls.filter(([path]) => path === "/generate/image/edit");
    expect(submits).toHaveLength(1);
    expect(JSON.parse(submits[0][1].body)).toEqual({
      image_base64: "Zml4dHVyZQ==", prompt: "Change the sky.", model_id: "editor", project_id: "project-2",
    });
  });

  it("resumes tracking without resubmitting when the panel returns", async () => {
    window.sessionStorage.setItem("creative-ai-studio.image-edit-job", "job_f5");
    requestJson.mockResolvedValue(failedJob);
    render(<ImageEditPanel source={null} projectId={null} models={[editor]} onCompleted={vi.fn()} />);
    await screen.findByRole("alert");
    expect(requestJson.mock.calls.map(([path]) => path)).toEqual(["/jobs/job_f5"]);
  });

  it("does not submit to a model that cannot condition on an image", async () => {
    render(<ImageEditPanel source={source} projectId={null} models={[inactive, text]} onCompleted={vi.fn()} />);
    fireEvent.click(screen.getByText('画像と文章で編集'));
    fireEvent.change(screen.getByLabelText("変えたい点"), { target: { value: "Make the sky blue." } });
    await waitFor(() => expect(screen.getByRole("button", { name: "画像から別テイクを作る" }).hasAttribute("disabled")).toBe(true));
    expect(requestJson).not.toHaveBeenCalled();
  });
});
