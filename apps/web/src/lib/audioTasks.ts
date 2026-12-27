import type { ModelOption } from "../components/promptFormTypes";
import type { Translate } from "../i18n";
import { isPlaceholderModel } from "./placeholderModels";
import { hasJapanese } from "./promptLanguage";

export type AudioTask = "text-to-music" | "text-to-speech" | "text-to-sound-effect";

/** The switch on the audio form, in the order a model is looked for at the start. */
export const audioTasks: ReadonlyArray<{ value: AudioTask; label: string }> = [
  { value: "text-to-music", label: "音楽" },
  { value: "text-to-speech", label: "声" },
  { value: "text-to-sound-effect", label: "効果音" },
];

/** An audio model's task; anything unlabelled, or no model yet, means music. */
export function audioTaskOf(model: ModelOption | undefined): AudioTask {
  return audioTasks.find((task) => task.value === model?.taskType)?.value ?? "text-to-music";
}

/** The model a form should start with: AI before built-in, then the manifest default. */
export function preferredModel(models: ModelOption[]): ModelOption | undefined {
  const available = models.filter((model) => model.isAvailable);
  const aiModels = available.filter((model) => !isPlaceholderModel(model));
  const candidates = aiModels.length > 0 ? aiModels : available;
  return candidates.find((model) => model.isDefault) ?? candidates[0];
}

/** Within the chosen task, or, before anyone chose, the first task that works. */
export function preferredAudioModel(
  models: ModelOption[],
  task: string,
): ModelOption | undefined {
  const tasks = audioTasks.filter(({ value }) => !task || value === task);
  for (const { value } of tasks) {
    const found = preferredModel(models.filter((model) => audioTaskOf(model) === value));
    if (found) return found;
  }
  return undefined;
}

/** Voices a speech model lets the user pick; empty when its engine decides. */
export function modelVoices(model: ModelOption | undefined): string[] {
  const voices = model?.defaultParams.voices;
  return Array.isArray(voices)
    ? voices.filter((voice): voice is string => typeof voice === "string")
    : [];
}

/** The chosen voice if this model has it, otherwise the model's own default. */
export function resolveVoice(model: ModelOption | undefined, chosen: string): string {
  const voices = modelVoices(model);
  if (voices.includes(chosen)) return chosen;
  const fallback = model?.defaultParams.voice;
  return typeof fallback === "string" && voices.includes(fallback) ? fallback : (voices[0] ?? "");
}

/** VOICEVOX decides its voices when it starts, so they are asked for, not declared. */
export function listsVoicesFromEngine(model: ModelOption | undefined): boolean {
  return typeof model?.defaultParams.speaker_id === "number";
}

const voiceLanguages: Record<string, string> = {
  j: "日本語",
  a: "英語（アメリカ）",
  b: "英語（イギリス）",
};
const voiceGenders: Record<string, string> = { f: "女性", m: "男性" };

/** Kokoro names a voice by language and gender: ``jf_alpha`` is Japanese, female. */
export function voiceLabel(voice: string, t: Translate): string {
  const match = /^([jab])([fm])_(.+)$/.exec(voice);
  if (!match) return voice;
  const name = match[3].charAt(0).toUpperCase() + match[3].slice(1);
  return t("{language}・{gender}（{name}）", {
    language: t(voiceLanguages[match[1]]),
    gender: t(voiceGenders[match[2]]),
    name,
  });
}

/** Why the chosen voice will misread the text, as an i18n key. */
export function voiceMismatchNote(voice: string, text: string): string | null {
  const japanese = hasJapanese(text);
  if (/^[ab][fm]_/.test(voice) && japanese) {
    return "この声は英語用です。日本語の文章は正しく読めないので、日本語の声を選んでください。";
  }
  if (/^j[fm]_/.test(voice) && !japanese && /[a-z]/i.test(text)) {
    return "この声は日本語用です。英語の文章は、英語の声のほうが自然に読めます。";
  }
  return null;
}
