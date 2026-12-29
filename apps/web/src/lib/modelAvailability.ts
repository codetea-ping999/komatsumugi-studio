import type { Translate } from "../i18n";

/**
 * Why a model is not usable yet, in the reader's language. `GET /models` words
 * this in English (core/model_readiness.py); paths and file names stay as they
 * are, and a reason not listed here is shown unchanged. The texts are also
 * dictionary keys; modelAvailability.test.ts checks their English entries.
 */
export const availabilityReasons: ReadonlyArray<{ pattern: RegExp; text: string }> = [
  { pattern: /^Local model path is missing: (?<detail>.+)$/s, text: "モデルのフォルダがまだありません: {detail}" },
  {
    pattern: /^(?:.+ model files are missing|Learned runtime weights are incomplete under .+?|Learned runtime entrypoint is missing|Configured GGUF model_file is missing): (?<detail>.+)$/s,
    text: "足りないファイル: {detail}",
  },
  { pattern: /^No \.gguf weight file is directly in the model folder\.$/, text: "足りないファイル: {detail}" },
  { pattern: /^More than one (?<detail>\.\w+) /, text: "{detail} ファイルが 2 つ以上あります。使う 1 つだけを残してください。" },
  { pattern: /^AudioCraft dependency is not installed\./, text: "AudioCraft が入っていません。手順は docs/model-download-guide.md にあります。" },
  { pattern: /^VOICEVOX is not running at (?<detail>\S+)\. /, text: "VOICEVOX が {detail} で動いていません。インストールして起動してから、もう一度確認してください。" },
  { pattern: /^The text endpoint is not running at (?<detail>\S+)\. /, text: "文章用の AI サーバーが {detail} で動いていません。起動してから、もう一度確認してください。" },
];

export function availabilityText(raw: string, t: Translate): string {
  for (const { pattern, text } of availabilityReasons) {
    const match = pattern.exec(raw);
    if (match) {
      return t(text, { detail: match.groups?.detail ?? "*.gguf" });
    }
  }
  return raw;
}
