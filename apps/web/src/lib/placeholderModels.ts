import type { MediaType, ModelOption } from "../components/promptFormTypes";

/**
 * Built-in runtimes that need no weights (manifest tag "no-weights") run fixed
 * drawing or text rules, not an AI model. They always "succeed", so every
 * screen that reports them has to say what they really make.
 */
export function isPlaceholderModel(model: Pick<ModelOption, "tags"> | null | undefined): boolean {
  return Boolean(model?.tags.includes("no-weights"));
}

/** The built-in runtimes above, for saved results that only record a model id. */
const placeholderModelIds = new Set([
  "storyboard-video",
  "storyboard-local",
  "procedural-mesh",
  "procedural-mesh-local",
  "template-writer",
  "template-writer-local",
]);

export function isPlaceholderModelId(modelId: string | null | undefined): boolean {
  return Boolean(modelId && placeholderModelIds.has(modelId));
}

/** True when a media type can only make placeholder output on this machine. */
export function hasOnlyPlaceholderModels(models: ModelOption[]): boolean {
  const available = models.filter((model) => model.isAvailable);
  return available.length > 0 && available.every(isPlaceholderModel);
}

/** What a placeholder result contains, as an i18n key. */
export function placeholderNote(mediaType: MediaType | "text"): string {
  if (mediaType === "3d") {
    return "AI は使いません。立方体や円柱などの基本の立体だけを作り、入力した物の形にはなりません。";
  }
  if (mediaType === "text") {
    return "AI は使いません。入力した言葉を定型文に当てはめた下書きです。";
  }
  return "AI は使いません。入力した文字と図形を並べた絵コンテで、入力した内容の映像にはなりません。";
}
