import type { MediaType, ModelOption } from "../components/promptFormTypes";
import { isPlaceholderModel } from "./placeholderModels";

export function hasJapanese(text: string): boolean {
  return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(text);
}

/**
 * The image, music and video models the Studio runs were trained on English
 * text. A Japanese prompt still "succeeds", but its content is mostly lost, so
 * the form says so instead of letting the result look like a bug.
 */
export function needsEnglishPrompt(
  mediaType: MediaType,
  model: ModelOption | undefined,
  prompt: string,
): boolean {
  if (!model || mediaType === "3d" || isPlaceholderModel(model)) return false;
  if (model.taskType === "text-to-speech") return false;
  return hasJapanese(prompt);
}
