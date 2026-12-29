import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { addWord, suggestPrompt, type FavoriteInsights } from "../lib/favoriteInsights";
import { requestJson } from "../studioClient";
import { FavoriteSuggestions } from "./FavoriteSuggestions";
import type { ModelOption } from "./promptFormTypes";

vi.mock("../studioClient", () => ({ requestJson: vi.fn() }));
const request = vi.mocked(requestJson);
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const insights: FavoriteInsights = {
  favorite_total: 3,
  work_total: 8,
  models: [{ name: "sdxl", favorites: 2, works: 5 }, { name: "gone", favorites: 1, works: 1 }],
  words: [{ name: "夕焼け", favorites: 2, works: 2 }, { name: "neon", favorites: 2, works: 3 }],
  prompts: [{ asset_id: "a", prompt: "雪の森" }, { asset_id: "b", prompt: "neon city" }],
};
const sdxl = { id: "sdxl", displayName: "SDXL", isAvailable: true } as ModelOption;

function Harness({ onModel = vi.fn() }: { onModel?: (id: string) => void }) {
  const [prompt, setPrompt] = useState("港町");
  return <>
    <output>{prompt}</output>
    <FavoriteSuggestions mediaType="image" prompt={prompt} modelId="flux" modelOptions={[sdxl]}
      disabled={false} onPrompt={setPrompt} onModel={onModel} />
  </>;
}
function open() {
  // jsdom fires the toggle event itself.
  document.querySelector("details")!.open = true;
}
const prompt = () => document.querySelector("output")!.textContent;

it("keeps one language per prompt and walks through the favorites", () => {
  expect(addWord("雪の森、", "夕焼け")).toBe("雪の森、夕焼け");
  expect(addWord("Neon city", "neon")).toBe("Neon city");
  expect(suggestPrompt(insights, 0)).toBe("雪の森、夕焼け");
  expect(suggestPrompt(insights, 1)).toBe("neon city");
  expect(suggestPrompt({ ...insights, prompts: [] }, 0)).toBeNull();
});

it("puts a suggestion in the prompt, undoes it, and adds a single word", async () => {
  request.mockResolvedValue(insights);
  const onModel = vi.fn();
  render(<Harness onModel={onModel} />);
  expect(request).not.toHaveBeenCalled();
  open();
  fireEvent.click(await screen.findByText("入力欄に入れる"));
  expect(prompt()).toBe("雪の森、夕焼け");
  fireEvent.click(screen.getByText("元に戻す"));
  expect(prompt()).toBe("港町");
  fireEvent.click(screen.getByRole("button", { name: "+ 夕焼け" }));
  expect(prompt()).toBe("港町、夕焼け");
  expect((screen.getByRole("button", { name: "✓ 夕焼け" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "SDXL を使う" }));
  expect(onModel).toHaveBeenCalledWith("sdxl");
  expect(screen.getByText("今は使えません")).toBeTruthy();
});

it("explains an empty list and offers a retry after a failure", async () => {
  request.mockRejectedValueOnce(new Error("offline"));
  render(<Harness />);
  open();
  await screen.findByRole("alert");
  request.mockResolvedValue({ favorite_total: 0, work_total: 2, models: [], words: [], prompts: [] });
  fireEvent.click(screen.getByText("再試行"));
  await screen.findByText(/お気に入りがまだありません/);
});
