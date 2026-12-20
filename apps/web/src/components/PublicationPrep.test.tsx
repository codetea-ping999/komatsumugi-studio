import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { requestJson } from "../studioClient";
import { PublicationPrep } from "./PublicationPrep";

vi.mock("../studioClient", () => ({ requestJson: vi.fn() }));

beforeEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("only saves the edited caption and the requested image after two confirmations", async () => {
  vi.mocked(requestJson).mockResolvedValue({
    package_directory: "/local/package", image_file: "image.png", caption_file: "caption.txt",
  });
  render(<PublicationPrep assetId="asset_123" />);
  fireEvent.click(screen.getByRole("button", { name: "投稿の準備" }));
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "PNGと投稿文を端末に保存" });
  expect(save.disabled).toBe(true);
  expect(screen.getByLabelText<HTMLTextAreaElement>("投稿文（任意）").value).toBe("");
  fireEvent.change(screen.getByLabelText("投稿文（任意）"), { target: { value: "確認した本文" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /全年齢向け/ }));
  expect(save.disabled).toBe(true);
  expect(requestJson).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: /権利・許可/ }));
  fireEvent.click(save);
  await screen.findByText("/local/package");
  expect(requestJson).toHaveBeenCalledTimes(1);
  expect(requestJson).toHaveBeenCalledWith("/gallery/asset_123/publish-package", expect.objectContaining({
    method: "POST",
    body: JSON.stringify({
      caption: "確認した本文", confirms_general_audience: true, confirms_publication_rights: true,
    }),
  }));
});

it("surfaces a local export error and does not claim the package exists", async () => {
  vi.mocked(requestJson).mockRejectedValue(new Error("local failure"));
  render(<PublicationPrep assetId="asset_456" />);
  fireEvent.click(screen.getByRole("button", { name: "投稿の準備" }));
  for (const button of screen.getAllByRole("checkbox")) fireEvent.click(button);
  fireEvent.click(screen.getByRole("button", { name: "PNGと投稿文を端末に保存" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("保存できませんでした"));
});
