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
    pattern: /needs you to accept its licence on Hugging Face/i,
    message: "配布元での同意とサインインがまだのため、ダウンロードできません。次の 2 つを済ませてから、もう一度押してください。",
  },
  {
    pattern: /^Not enough free disk space/i,
    message: "空き容量が足りません。ディスクの空きを増やしてから、もう一度押してください。",
  },
  {
    pattern: /^The install location already has files/i,
    message: "配置先に別のファイルがあります。置き換えると、今あるファイルは消さずに、日時を付けた隣のフォルダへ移します。",
  },
  {
    pattern: /^Hugging Face could not be reached/i,
    message: "配布元（Hugging Face）に接続できませんでした。インターネット接続を確認して、もう一度押してください。",
  },
  {
    pattern: /^Downloading \S+ failed/i,
    message: "ダウンロードが途中で止まりました。もう一度押すと最初からやり直します。",
  },
  {
    pattern: /model files are missing|^Model path does not exist|weights are incomplete/i,
    message: "使うモデルがまだ入っていません。「準備」画面でダウンロードするか、モデルのフォルダを置いてください。",
  },
  {
    pattern: /needs an NVIDIA GPU and a CUDA build of PyTorch/i,
    message: "このモデルは NVIDIA の GPU がないと動きません。別の動画モデルを選んでください。",
  },
  {
    pattern: /makes up to \d+ frames/i,
    message: "このモデルで作れる長さを超えています。秒数を短くして、もう一度生成してください。",
  },
  {
    pattern: /VOICEVOX engine is not running/i,
    message: "VOICEVOX に接続できませんでした。VOICEVOX を起動してから、もう一度生成してください。",
  },
  {
    pattern: /^process_interrupted/i,
    message: "生成中にアプリが終了したため、中断されました。もう一度生成してください。",
  },
  {
    pattern: /Storyboard is too large to render/i,
    message: "長さかサイズが大きすぎて作れません。秒数を短くするか、サイズを小さくしてください。",
  },
  {
    pattern: /took too long to answer\.$/i,
    message: "言語モデルの返事に時間がかかりすぎました。軽いモデルに替えて、もう一度「整理する」を押してください。",
  },
  {
    pattern: /^Unknown local language model server|(Strata|Ollama|LM Studio|LOCAL_PROMPT_LLM_URL).* could not be reached/i,
    message: "言語モデルを呼び出せませんでした。起動しているか確かめて、もう一度「整理する」を押してください。",
  },
  {
    pattern: /answered with an error \(\d+\)/i,
    message: "選んだ言語モデルを使えませんでした。別のモデルを選んで、もう一度「整理する」を押してください。",
  },
  {
    pattern: /did not return a usable prompt|sent an answer the Studio cannot read/i,
    message: "言語モデルがうまく整理できませんでした。もう一度押すか、別のモデルを選んでください。",
  },
  {
    pattern: /out of memory|Invalid buffer size/i,
    message:
      "メモリが足りませんでした。サイズや別案の数を小さくするか、ほかの重いアプリを閉じてから試してください。",
  },
  {
    pattern: /^(ValueError: )?LoRA .+ is made for .+, but model .+ needs/i,
    message:
      "この LoRA は選んだモデルに合いません。別の LoRA を選ぶか、「ベースモデルのみ」にしてください。",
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
  {
    pattern: /Asset file is missing/i,
    message: "元のファイルが見つかりません。移動や削除をしていないか確認してください。",
  },
  {
    pattern: /^Internal Server Error$|^500 /i,
    message: "Studio の内部で問題が起きました。もう一度試しても直らないときは、API のログを確認してください。",
  },
];

export function friendlyError(raw: string, t: Translate): string {
  const known = friendlyErrors.find(({ pattern }) => pattern.test(raw));
  return known ? t(known.message) : raw;
}
