import { requestJson } from "../studioClient";

export type EngineVoice = { id: string; name: string; style: string };
export type EngineVoices = { voices: EngineVoice[]; defaultVoice: string };

export async function fetchEngineVoices(modelId: string): Promise<EngineVoices> {
  const payload = await requestJson<{ voices: EngineVoice[]; default_voice: string }>(
    `/models/${encodeURIComponent(modelId)}/voices`,
  );
  return { voices: payload.voices, defaultVoice: payload.default_voice };
}

/** One group per character, in the engine's own order. */
export function groupByCharacter(voices: EngineVoice[]): Array<[string, EngineVoice[]]> {
  const groups = new Map<string, EngineVoice[]>();
  for (const voice of voices) {
    groups.set(voice.name, [...(groups.get(voice.name) ?? []), voice]);
  }
  return [...groups];
}

/**
 * The voice to send. An empty string leaves it to the engine's standard voice,
 * which is also what the form says when the list could not be read.
 */
export function resolveEngineVoice(
  list: EngineVoices | null,
  failed: boolean,
  chosen: string,
): string {
  if (failed) return "";
  // Another model's voice, such as Kokoro's "jf_alpha", is never a number.
  if (!list) return /^\d+$/.test(chosen) ? chosen : "";
  const has = (id: string) => list.voices.some((voice) => voice.id === id);
  if (has(chosen)) return chosen;
  return has(list.defaultVoice) ? list.defaultVoice : (list.voices[0]?.id ?? "");
}
