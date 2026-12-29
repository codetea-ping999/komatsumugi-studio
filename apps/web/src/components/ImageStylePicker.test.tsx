import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PromptForm } from "./PromptForm";

const night = {
  id: "bible_9",
  name: "夜の港",
  prompt_fragment: "teal night harbor, lantern light",
  negative_fragment: "daylight",
  attributes: { model_id: "", width: "1216", height: "832", steps: "24", guidance_scale: "5", based_on: "anime" },
};

let stored: Array<typeof night>;
let failing: boolean;
let calls: Array<{ method: string; url: string; body: Record<string, unknown> | null }>;

beforeEach(() => {
  stored = [];
  failing = false;
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ method, url: String(url), body });
      if (failing) return new Response(JSON.stringify({ detail: "disk error" }), { status: 500 });
      if (method === "GET") return new Response(JSON.stringify({ items: stored }));
      if (method === "DELETE") return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ ...night, ...body }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const promptField = () => screen.getByLabelText("プロンプト") as HTMLTextAreaElement;
const button = (name: string) => screen.getByRole("button", { name });

function open() {
  const onSubmit = vi.fn();
  render(<PromptForm mediaType="image" onSubmit={onSubmit} />);
  return { user: userEvent.setup(), onSubmit };
}

describe("ImageStylePicker", () => {
  it("copies a style with the size on the form, and uses the copy", async () => {
    const { user, onSubmit } = open();
    await user.type(promptField(), "a lighthouse");
    await user.click(button("シネマティック"));
    await user.click(button("複製して変える"));

    const words = screen.getByLabelText("いつも足す言葉（英語がおすすめ）");
    const original = (words as HTMLTextAreaElement).value;
    await user.clear(words);
    await user.type(words, "paper craft");
    const name = screen.getByLabelText("作風の名前");
    await user.clear(name);
    // Enter in the name must not start a job.
    await user.type(name, "紙の作風{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(button("この作風を保存"));

    const added = await screen.findByRole("button", { name: "紙の作風" });
    expect(added.getAttribute("aria-pressed")).toBe("true");
    expect(calls[calls.length - 1]).toMatchObject({
      method: "POST",
      body: {
        kind: "style",
        name: "紙の作風",
        prompt_fragment: "paper craft",
        attributes: { based_on: "cinematic" },
      },
    });
    expect(promptField().value).toBe("a lighthouse, paper craft");
    expect(promptField().value).not.toContain(original);
  });

  it("applies a saved style, swaps its words after an edit, and deletes it after confirming", async () => {
    stored = [night];
    const { user, onSubmit } = open();
    await user.type(promptField(), "a cat");
    await user.click(await screen.findByRole("button", { name: "夜の港" }));
    await user.click(button("生成する"));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: "a cat, teal night harbor, lantern light",
        width: 1216,
        height: 832,
        steps: 24,
        guidanceScale: 5,
      }),
    );

    await user.click(button("作風を直す"));
    const words = screen.getByLabelText("いつも足す言葉（英語がおすすめ）");
    await user.clear(words);
    await user.type(words, "red dusk");
    await user.click(button("この作風を保存"));
    await waitFor(() => expect(promptField().value).toBe("a cat, red dusk"));
    expect(calls[calls.length - 1]).toMatchObject({ method: "PATCH" });

    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    await user.click(button("作風を削除"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(button("夜の港")).toBeTruthy();
    await user.click(button("作風を削除"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "夜の港" })).toBeNull());
    expect(calls[calls.length - 1]).toMatchObject({ method: "DELETE" });
  });

  it("keeps the edit when saving fails", async () => {
    const { user } = open();
    await user.click(button("アニメ"));
    await user.click(button("複製して変える"));
    failing = true;
    await user.click(button("この作風を保存"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByLabelText("作風の名前") as HTMLInputElement).value).toBe("アニメのコピー");
    failing = false;
    await user.click(button("この作風を保存"));
    expect(await screen.findByRole("button", { name: "アニメのコピー" })).toBeTruthy();
  });

  it("offers the built-in styles when the saved ones cannot be read, and reads again", async () => {
    failing = true;
    stored = [night];
    const { user } = open();
    await screen.findByText(/保存した作風を読み込めませんでした/);
    expect(button("ポートレート")).toBeTruthy();
    failing = false;
    await user.click(button("もう一度読み込む"));
    expect(await screen.findByRole("button", { name: "夜の港" })).toBeTruthy();
    expect(screen.queryByText(/保存した作風を読み込めませんでした/)).toBeNull();
  });
});
