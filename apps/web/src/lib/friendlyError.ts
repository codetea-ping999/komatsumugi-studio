import type { Translate } from "../i18n";

/**
 * Known failures, in words that say what to do next. The API reports errors in
 * English (or as a raw exception), so anything not listed here is shown as is.
 * These literals are also dictionary keys; friendlyError.test.ts checks that
 * each one has an English entry.
 */
export const friendlyErrors: ReadonlyArray<{ pattern: RegExp; message: string }> = [
  {
    pattern: /^(TypeError: )?(Failed to fetch|Load failed|NetworkError when attempting)/i,
    message: "API に接続できませんでした。起動しているか「準備」画面で確認してください。",
  },
  {
    pattern: /VOICEVOX engine is not running/i,
    message: "VOICEVOX に接続できませんでした。VOICEVOX を起動してから、もう一度生成してください。",
  },
  {
    pattern: /Storyboard is too large to render/i,
    message: "長さかサイズが大きすぎて作れません。秒数を短くするか、サイズを小さくしてください。",
  },
  {
    pattern: /out of memory|Invalid buffer size/i,
    message:
      "メモリが足りませんでした。サイズや別案の数を小さくするか、ほかの重いアプリを閉じてから試してください。",
  },
  {
    pattern: /does not support task_type=/i,
    message: "選んだモデルはこの種類の生成に対応していません。別のモデルを選んでください。",
  },
  {
    pattern: /^body(\.\w+)*\.prompt: |prompt must not be empty|Narration text must not be empty/i,
    message: "プロンプトを入力してください。",
  },
  {
    pattern: /no space left on device|database or disk is full/i,
    message: "保存先の空き容量が足りません。空きを作ってから試してください。",
  },
];

export function friendlyError(raw: string, t: Translate): string {
  const known = friendlyErrors.find(({ pattern }) => pattern.test(raw));
  return known ? t(known.message) : raw;
}
