import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Model3DFinish } from "./Model3DFinish";

afterEach(cleanup);

it("starts from the current height and sends what was chosen", () => {
  const onFinish = vi.fn();
  render(<Model3DFinish height={0.6789} disabled={false} onFinish={onFinish} />);
  const height = screen.getByLabelText<HTMLInputElement>("高さ（m）");
  expect(height.value).toBe("0.68");
  fireEvent.change(height, { target: { value: "1.8" } });
  fireEvent.change(screen.getByLabelText("起こす向き"), { target: { value: "z" } });
  fireEvent.change(screen.getByLabelText("横に回す"), { target: { value: "90" } });
  fireEvent.click(screen.getByText("整えたモデルを作る"));
  expect(onFinish).toHaveBeenCalledWith({ height_m: 1.8, up_axis: "z", yaw_degrees: 90 });
});

it("refuses a height that is missing or out of range", () => {
  render(<Model3DFinish height={null} disabled={false} onFinish={vi.fn()} />);
  const button = screen.getByText<HTMLButtonElement>("整えたモデルを作る");
  expect(button.disabled).toBe(false);
  for (const value of ["", "0", "101"]) {
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value } });
    expect(button.disabled).toBe(true);
    expect(screen.getByRole("alert")).toBeTruthy();
  }
});
