import { describe, expect, it } from "vitest";
import type { ModelOption } from "../components/promptFormTypes";
import { needsEnglishPrompt } from "./promptLanguage";

const model = (overrides: Partial<ModelOption> = {}) =>
  ({ id: "m", tags: [], taskType: "text-to-image", ...overrides }) as unknown as ModelOption;

describe("needsEnglishPrompt", () => {
  it("flags Japanese only for models that read English", () => {
    expect(needsEnglishPrompt("image", model(), "灯台のロボット")).toBe(true);
    expect(needsEnglishPrompt("image", model(), "a robot in a lighthouse")).toBe(false);
    expect(needsEnglishPrompt("video", model({ tags: ["no-weights"] }), "灯台")).toBe(false);
    expect(needsEnglishPrompt("audio", model({ taskType: "text-to-speech" }), "こんにちは")).toBe(false);
  });
});
