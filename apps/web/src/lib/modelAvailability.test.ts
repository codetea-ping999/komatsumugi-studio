import { describe, expect, it } from "vitest";
import { translate } from "../i18n";
import { en } from "../i18n/en";
import { availabilityReasons, availabilityText } from "./modelAvailability";

const ja = (text: string, vars?: Record<string, string | number>) => translate("ja", text, vars);

describe("availabilityText", () => {
  // The left side is what core/model_readiness.py answers.
  it.each([
    ["Local model path is missing: ./models/image/sdxl", "モデルのフォルダがまだありません: ./models/image/sdxl"],
    ["Diffusers model files are missing: unet/config.json, vae/config.json", "足りないファイル: unet/config.json, vae/config.json"],
    ["Learned runtime weights are incomplete under ./models/video/x: model_index.json", "足りないファイル: model_index.json"],
    ["No .gguf weight file is directly in the model folder.", "足りないファイル: *.gguf"],
    ["More than one .pth weight file is in the Kokoro model folder; keep one.", ".pth ファイルが 2 つ以上あります。使う 1 つだけを残してください。"],
    [
      "VOICEVOX is not running at http://127.0.0.1:50021. Install and start VOICEVOX, then check again.",
      "VOICEVOX が http://127.0.0.1:50021 で動いていません。インストールして起動してから、もう一度確認してください。",
    ],
  ])("says %s in Japanese", (raw, expected) => {
    expect(availabilityText(raw, ja)).toBe(expected);
  });

  it("shows an unknown reason unchanged", () => {
    expect(availabilityText("Something new.", ja)).toBe("Something new.");
  });

  it("has an English entry for every reason", () => {
    expect(availabilityReasons.filter(({ text }) => !(text in en))).toEqual([]);
  });
});
