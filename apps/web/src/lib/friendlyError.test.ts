import { describe, expect, it } from "vitest";
import { en } from "../i18n/en";
import { translate } from "../i18n";
import { friendlyError, friendlyErrors } from "./friendlyError";

const t = (text: string) => translate("ja", text);

describe("friendlyError", () => {
  it.each([
    ["Failed to fetch", /API に接続/],
    ["VOICEVOX engine is not running at http://127.0.0.1:50021. Start VOICEVOX and try again.", /VOICEVOX を起動/],
    ["MPS backend out of memory (MPS allocated: 40 GB)", /メモリ/],
    [
      "LoRA 'old.safetensors' is made for SD 1.5, but model 'sdxl' needs SDXL LoRAs.",
      /この LoRA は選んだモデルに合いません/,
    ],
    ["body.prompt: String should have at least 1 character", /プロンプトを入力/],
  ])("explains %s", (raw, expected) => {
    expect(friendlyError(raw, t)).toMatch(expected);
  });

  it("shows an unknown error unchanged", () => {
    expect(friendlyError("body.prompt_strength: too large", t)).toBe(
      "body.prompt_strength: too large",
    );
  });

  it("has an English entry for every message", () => {
    expect(friendlyErrors.filter(({ message }) => !(message in en))).toEqual([]);
  });
});
