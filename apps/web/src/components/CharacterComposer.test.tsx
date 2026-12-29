import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "../i18n/en";
import { easyChoices, fillPicks, forgetReplaced, readAdded, storeAdded, type Character } from "../lib/characters";
import { PromptForm } from "./PromptForm";

const hana: Character = {
  id: "bible_1",
  name: "ハナ",
  prompt_fragment: "short silver hair, blue eyes",
  negative_fragment: "hat",
  tokens: ["hanachar"],
  attributes: { outfit: "navy coat", age: "20" },
  lora: { path: "/loras/hana.safetensors", scale: 0.6 },
};
const models = [
  {
    id: "sdxl",
    displayName: "SDXL",
    defaultParams: {},
    tags: [],
    isAvailable: true,
    isDefault: true,
    runtimeStatus: "ready",
    availabilityMessage: "",
    installPath: "",
    supportsLocalInstall: false,
    loraBaseModel: "SDXL",
  },
];
const lora = (baseModel: string) => [
  {
    id: "hana",
    displayName: "Hana LoRA",
    path: "/loras/hana.safetensors",
    relativePath: "hana.safetensors",
    baseModel,
  },
  {
    id: "style",
    displayName: "Style LoRA",
    path: "/loras/style.safetensors",
    relativePath: "style.safetensors",
  },
];

let stored: Character[];
let failing: boolean;
let calls: Array<{ method: string; url: string; body: Record<string, unknown> | null }>;

beforeEach(() => {
  window.localStorage.clear();
  stored = [hana];
  failing = false;
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      // The style picker shares the form and the bible API; these tests are about characters.
      if (url.includes("kind=style")) return new Response(JSON.stringify({ items: [] }));
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ method, url, body });
      if (failing) return new Response(JSON.stringify({ detail: "disk error" }), { status: 500 });
      if (method === "GET") return new Response(JSON.stringify({ items: stored }));
      if (method === "DELETE") return new Response(null, { status: 204 });
      const base = { ...hana, id: "bible_2", negative_fragment: "", tokens: [] };
      return new Response(JSON.stringify({ ...(method === "PATCH" ? hana : base), ...body }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const promptField = () => screen.getByLabelText("プロンプト") as HTMLTextAreaElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const pick = (group: string, name: string) =>
  within(screen.getByRole("group", { name: group })).getByRole("button", { name });

async function open(props: Partial<Parameters<typeof PromptForm>[0]> = {}) {
  const user = userEvent.setup();
  const onSubmit = vi.fn();
  render(
    <PromptForm
      mediaType="image"
      modelOptions={models}
      loraOptions={lora("SDXL")}
      onSubmit={onSubmit}
      {...props}
    />,
  );
  // Characters are read only once the pick tab is opened.
  expect(calls).toEqual([]);
  await user.click(screen.getByRole("tab", { name: "選んで作る" }));
  return { user, onSubmit };
}

describe("CharacterComposer", () => {
  it("applies the picks, submits them, and restores the earlier draft", async () => {
    const { user, onSubmit } = await open({ initialValues: { prompt: "old", negativePrompt: "text" } });
    await user.click(await screen.findByRole("button", { name: "ハナ" }));
    await user.click(pick("表情", "微笑み"));
    await user.type(screen.getByLabelText("ひとこと追加（任意）"), "holding a book");
    await user.click(button("選んだ内容を反映"));

    const prompt =
      "solo, fully clothed, hanachar, short silver hair, blue eyes, navy coat, gentle smile, holding a book";
    expect(promptField().value).toBe(prompt);
    await user.click(button("生成する"));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt,
        negativePrompt: "text, hat",
        loraPath: "/loras/hana.safetensors",
        loraScale: 0.6,
      }),
    );

    // Applying twice still goes back to what the user had written.
    await user.click(pick("衣装", "和服"));
    await user.click(button("選んだ内容を反映"));
    expect(promptField().value).toContain("kimono");
    expect(promptField().value).not.toContain("navy coat");
    await user.click(button("反映前に戻す"));
    expect(promptField().value).toBe("old");
    await user.click(button("生成する"));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "old", negativePrompt: "text", loraPath: "" }),
    );
  });

  it("does not offer undo once the prompt was edited by hand", async () => {
    const { user } = await open();
    await user.click(await screen.findByRole("button", { name: "ハナ" }));
    await user.click(button("選んだ内容を反映"));
    await user.type(promptField(), " edited");
    expect(screen.queryByRole("button", { name: "反映前に戻す" })).toBeNull();
  });

  it("leaves out a LoRA that does not fit the model, and says so", async () => {
    const { user, onSubmit } = await open({ loraOptions: lora("FLUX") });
    await user.click(await screen.findByRole("button", { name: "ハナ" }));
    expect(screen.getByText(/選択中のモデルに合わない/)).toBeTruthy();
    await user.click(button("選んだ内容を反映"));
    await user.click(button("生成する"));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ loraPath: "" }));
  });

  it("takes the last character's negative words and LoRA off again", async () => {
    stored = [hana, { ...hana, id: "bible_2", name: "ソラ", negative_fragment: "glasses", lora: null }];
    const { user, onSubmit } = await open({
      initialValues: { negativePrompt: "text", loraPath: "/loras/style.safetensors", loraScale: 0.4 },
    });
    await user.type(screen.getByLabelText("1. 主役・内容"), "a small robot");
    const applyAndSend = async () => {
      await user.click(button("選んだ内容を反映"));
      await user.click(button("生成する"));
    };
    await user.click(await screen.findByRole("button", { name: "ハナ" }));
    await applyAndSend();

    // Another character: only that character's words, and not the first one's LoRA.
    await user.click(button("ソラ"));
    await applyAndSend();
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ negativePrompt: "text, glasses", loraPath: "" }),
    );

    // No character, after leaving the form in between: the user's own LoRA is back.
    await user.click(button("ハナ"));
    await applyAndSend();
    await user.click(screen.getByRole("tab", { name: "詳細" }));
    await user.click(screen.getByRole("tab", { name: "選んで作る" }));
    await screen.findByRole("button", { name: "ハナ" });
    await applyAndSend();
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        negativePrompt: "text",
        loraPath: "/loras/style.safetensors",
        loraScale: 0.4,
      }),
    );
  });

  it("keeps negative words that were the user's own", async () => {
    const { user, onSubmit } = await open({
      initialValues: { negativePrompt: "hat" },
    });
    await user.type(screen.getByLabelText("1. 主役・内容"), "a small robot");
    await user.click(await screen.findByRole("button", { name: "ハナ" }));
    await user.click(button("選んだ内容を反映"));
    await user.click(button("ハナ"));
    await user.click(button("選んだ内容を反映"));
    await user.click(button("生成する"));
    // "hat" was the user's own, so it was never the character's to remove.
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ negativePrompt: "hat", loraPath: "" }),
    );
  });

  it("keeps the words of a preset that replaced the character's", async () => {
    stored = [{ ...hana, negative_fragment: "watermark" }];
    const { user, onSubmit } = await open();
    await user.type(screen.getByLabelText("1. 主役・内容"), "a small robot");
    await user.click(await screen.findByRole("button", { name: "ハナ" }));
    await user.click(button("選んだ内容を反映"));
    await user.click(button("キービジュアル"));
    await user.click(button("ハナ"));
    await user.click(button("選んだ内容を反映"));
    await user.click(button("生成する"));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ negativePrompt: expect.stringMatching(/, watermark$/) }),
    );
  });

  it("forgets only what a loaded scene replaces", () => {
    const lora = { path: "/loras/hana.safetensors", previousPath: "", previousScale: "0.75" };
    storeAdded({ negative: "hat", lora });
    // A story scene brings its own negative words; the character's LoRA is still in the draft.
    forgetReplaced({ negativePrompt: "hat" });
    expect(readAdded()).toEqual({ negative: "", lora });
  });

  it("does not bring back the user's LoRA for a model it does not fit", async () => {
    stored = [{ ...hana, lora: null }];
    const { user, onSubmit } = await open({
      modelOptions: [...models, { ...models[0], id: "flux", displayName: "FLUX", isDefault: false, loraBaseModel: "FLUX" }],
      loraOptions: lora("SDXL").map((option) => ({ ...option, baseModel: "SDXL" })),
      initialValues: { modelId: "sdxl", loraPath: "/loras/style.safetensors" },
    });
    await user.type(screen.getByLabelText("1. 主役・内容"), "a small robot");
    await user.click(await screen.findByRole("button", { name: "ハナ" }));
    await user.click(button("選んだ内容を反映"));
    await user.selectOptions(document.querySelector("select[name=modelId]") as HTMLSelectElement, "flux");
    await user.click(button("ハナ"));
    await user.click(button("選んだ内容を反映"));
    await user.click(button("生成する"));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ modelId: "flux", loraPath: "" }),
    );
  });

  it("works from the subject alone when nothing is registered", async () => {
    stored = [];
    const { user } = await open();
    expect(await screen.findByText(/まだ登録がありません/)).toBeTruthy();
    expect(button("選んだ内容を反映").disabled).toBe(true);
    await user.type(screen.getByLabelText("1. 主役・内容"), "a small robot");
    await user.click(pick("構図", "全身"));
    await user.click(button("選んだ内容を反映"));
    expect(promptField().value).toBe("solo, fully clothed, a small robot, full body");
  });

  it("registers, edits without losing other settings, and deletes after confirming", async () => {
    const { user, onSubmit } = await open({ initialValues: { prompt: "ready to send" } });
    await user.click(await screen.findByRole("button", { name: "キャラクターを登録" }));
    expect(button("登録を保存").disabled).toBe(true);
    await user.type(screen.getByLabelText("名前"), "ソラ");
    await user.type(screen.getByLabelText("見た目（英語がおすすめ）"), "red hair");
    await user.type(screen.getByLabelText("名前"), "{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(button("登録を保存"));
    expect((await screen.findByRole("button", { name: "ソラ" })).getAttribute("aria-pressed")).toBe("true");
    expect(calls[calls.length - 1]).toMatchObject({
      method: "POST",
      body: { kind: "character", name: "ソラ", prompt_fragment: "red hair", attributes: {}, lora: null },
    });

    await user.click(button("ハナ"));
    await user.click(button("登録を編集"));
    await user.clear(screen.getByLabelText("いつもの衣装（任意）"));
    await user.click(button("登録を保存"));
    await screen.findByRole("button", { name: "登録を編集" });
    expect(calls[calls.length - 1]).toMatchObject({ method: "PATCH", body: { attributes: { age: "20" }, lora: hana.lora } });
    expect(calls[calls.length - 1]?.body?.attributes).not.toHaveProperty("outfit");

    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const before = calls.length;
    await user.click(button("登録を削除"));
    expect(calls.length).toBe(before);
    await user.click(button("登録を削除"));
    expect(confirm).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "ハナ" })).toBeNull());
  });

  it("reports a failed load and can try again", async () => {
    failing = true;
    const { user } = await open();
    expect(await screen.findByRole("alert")).toBeTruthy();
    failing = false;
    await user.click(button("もう一度読み込む"));
    expect(await screen.findByRole("button", { name: "ハナ" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("fills only open picks and has English for every choice", () => {
    const filled = fillPicks({ outfit: "kimono" }, undefined, () => 0);
    expect(filled).toMatchObject({ outfit: "kimono", expression: "gentle smile" });
    expect(fillPicks({}, undefined, () => 0).outfit).toBe("casual outfit");
    const labels = easyChoices.flatMap(({ label, options }) => [label, ...options.map(([name]) => name)]);
    expect(labels.filter((label) => !(label in en))).toEqual([]);
  });
});
