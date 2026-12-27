import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { requestJson } from "../studioClient";
import { Model3DOptimize } from "./Model3DOptimize";

vi.mock("../studioClient", () => ({ requestJson: vi.fn() }));
const request = vi.mocked(requestJson);

afterEach(() => {
  cleanup();
  request.mockReset();
});

function open(triangleCount: number, onOptimize = vi.fn()) {
  const { container } = render(
    <Model3DOptimize triangleCount={triangleCount} disabled={false} onOptimize={onOptimize} />,
  );
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  return onOptimize;
}

it("starts at half the triangles and sends what was chosen", async () => {
  request.mockResolvedValue({ blender: { available: true, version: "5.2.0", problem: null } });
  const onOptimize = open(5000);
  const target = await screen.findByRole<HTMLInputElement>("spinbutton");
  expect(target.value).toBe("2500");
  fireEvent.change(target, { target: { value: "1200" } });
  fireEvent.click(screen.getByLabelText(/遠くで使う軽い形も作る/));
  fireEvent.click(screen.getByText("軽くしたモデルを作る"));
  expect(onOptimize).toHaveBeenCalledWith({ target_triangles: 1200, distance_levels: true, collision: true });
});

it("says why Blender cannot be used and checks again on request", async () => {
  request.mockResolvedValueOnce({ blender: { available: false, version: null, problem: "not_found" } });
  open(5000);
  expect((await screen.findByRole("alert")).textContent).toContain("Blender が見つかりません");
  expect(screen.queryByText("軽くしたモデルを作る")).toBeNull();
  request.mockResolvedValueOnce({ blender: { available: true, version: "5.2.0", problem: null } });
  fireEvent.click(screen.getByText("もう一度確かめる"));
  expect(await screen.findByText("軽くしたモデルを作る")).toBeTruthy();
});

it("does not offer work that would change nothing", async () => {
  request.mockResolvedValue({ blender: { available: true, version: "5.2.0", problem: null } });
  open(12);
  const button = await screen.findByText<HTMLButtonElement>("軽くしたモデルを作る");
  expect(button.disabled).toBe(false);
  expect(screen.getByLabelText<HTMLInputElement>(/遠くで使う軽い形も作る/).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/当たり判定用の形も作る/));
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "50" } });
  expect(screen.getByRole("alert")).toBeTruthy();
});
