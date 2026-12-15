import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlbViewer } from "./GlbViewer";

const handle = { rotate: vi.fn(), zoom: vi.fn(), reset: vi.fn(), dispose: vi.fn() };
const createGlbScene = vi.fn();

vi.mock("../lib/glbScene", () => ({
  createGlbScene: (...args: unknown[]) => createGlbScene(...args),
}));

const fetchMock = vi.fn();

describe("GlbViewer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createGlbScene.mockResolvedValue(handle);
    fetchMock.mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const resetButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "視点を戻す" });

  it("downloads nothing until asked, then enables the view controls", async () => {
    render(<GlbViewer url="/outputs/models3d/a.glb" />);
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "回して見る" }));
    await waitFor(() => expect(resetButton().disabled).toBe(false));
    expect(fetchMock).toHaveBeenCalledWith("/outputs/models3d/a.glb", expect.anything());

    fireEvent.click(screen.getByRole("button", { name: "拡大" }));
    expect(handle.zoom).toHaveBeenCalledWith(0.8);

    fireEvent.click(screen.getByRole("button", { name: "ビューアを閉じる" }));
    expect(handle.dispose).toHaveBeenCalled();
  });

  it("reads a local file without any request", async () => {
    render(<GlbViewer url={null} />);
    const file = new File(["glTF"], "room.glb");
    Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(4) });

    fireEvent.change(screen.getByLabelText("手元の GLB を開く", { selector: "input" }), {
      target: { files: [file] },
    });

    await waitFor(() => expect(resetButton().disabled).toBe(false));
    expect(screen.getByText("room.glb")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says so in text when the model cannot be shown", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 });
    render(<GlbViewer url="/outputs/models3d/missing.glb" />);

    fireEvent.click(screen.getByRole("button", { name: "回して見る" }));

    expect((await screen.findByRole("alert")).textContent).toContain("3D を表示できませんでした");
    expect(createGlbScene).not.toHaveBeenCalled();
  });

  it("starts a fresh load when asked again after an error", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 });
    render(<GlbViewer url="/outputs/models3d/a.glb" />);

    fireEvent.click(screen.getByRole("button", { name: "回して見る" }));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "回して見る" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(resetButton().disabled).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
