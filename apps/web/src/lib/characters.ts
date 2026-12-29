import { requestJson } from "../studioClient";

/** The parts of a character bible entry that easy creation reads and edits. */
export type Character = {
  id: string;
  name: string;
  prompt_fragment: string;
  negative_fragment: string;
  tokens: string[];
  attributes: Record<string, string>;
  lora: { path?: string; scale?: number; [key: string]: unknown } | null;
};

export type CharacterFields = Pick<
  Character,
  "name" | "prompt_fragment" | "attributes" | "lora"
>;

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export async function fetchCharacters(): Promise<Character[]> {
  return (await requestJson<{ items: Character[] }>("/bible?kind=character")).items;
}

export function saveCharacter(fields: CharacterFields, id?: string): Promise<Character> {
  return id
    ? requestJson(`/bible/${encodeURIComponent(id)}`, json("PATCH", fields))
    : requestJson("/bible", json("POST", { kind: "character", ...fields }));
}

export function deleteCharacter(id: string): Promise<void> {
  return requestJson(`/bible/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** "" leaves the choice to the model. Image models read English, so the values are English. */
export const USUAL_OUTFIT = "usual";

export const easyChoices: ReadonlyArray<{
  id: "style" | "outfit" | "expression" | "framing" | "background";
  label: string;
  options: ReadonlyArray<readonly [label: string, value: string]>;
}> = [
  {
    id: "style",
    label: "画風",
    options: [
      ["アニメ風", "anime screencap, cel shading"],
      ["挿絵風", "light novel illustration"],
      ["水彩風", "watercolor painting"],
      ["写真風", "photorealistic"],
    ],
  },
  {
    id: "outfit",
    label: "衣装",
    options: [
      ["いつもの衣装", USUAL_OUTFIT],
      ["私服", "casual outfit"],
      ["ドレス", "elegant dress"],
      ["和服", "kimono"],
    ],
  },
  {
    id: "expression",
    label: "表情",
    options: [
      ["微笑み", "gentle smile"],
      ["クール", "serene expression"],
      ["照れ顔", "blushing smile"],
    ],
  },
  {
    id: "framing",
    label: "構図",
    options: [
      ["顔アップ", "close-up portrait"],
      ["上半身", "upper body"],
      ["全身", "full body"],
    ],
  },
  {
    id: "background",
    label: "背景",
    options: [
      ["夕暮れの中庭", "stone courtyard at dusk, warm lanterns"],
      ["桜並木", "cherry blossom trees"],
      ["海辺", "seaside at sunset"],
      ["カフェ", "cozy cafe"],
      ["夜景", "city night lights"],
    ],
  },
];

export type EasyPicks = Partial<Record<(typeof easyChoices)[number]["id"], string>>;

const usualOutfit = (character: Character | undefined) => character?.attributes.outfit?.trim() ?? "";

/** Fills only what was left open; a character without a usual outfit is not given one. */
export function fillPicks(
  picks: EasyPicks,
  character: Character | undefined,
  random: () => number = Math.random,
): EasyPicks {
  const filled = { ...picks };
  for (const { id, options } of easyChoices) {
    if (filled[id]) continue;
    const open = options.filter(([, value]) => value !== USUAL_OUTFIT || usualOutfit(character));
    filled[id] = open[Math.floor(random() * open.length)][1];
  }
  return filled;
}

export function buildCharacterPrompt(
  character: Character | undefined,
  subject: string,
  picks: EasyPicks,
  note: string,
): string {
  const who = character
    ? [...character.tokens, character.prompt_fragment.trim() || character.name]
    : [subject];
  const parts = easyChoices.map(({ id }) => {
    const value = picks[id] ?? "";
    // The usual outfit is part of who the character is, so it stays unless another is picked.
    return id === "outfit" && (!value || value === USUAL_OUTFIT) ? usualOutfit(character) : value;
  });
  return ["solo, fully clothed", ...who, ...parts, note]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
}

/** What the last apply put into the draft, so that the next one can take it off again. */
export type Added = {
  negative: string;
  lora: { path: string; previousPath: string; previousScale: string } | null;
};

export const nothingAdded: Added = { negative: "", lora: null };

// Kept as long as the draft itself (lib/composerSession.ts), which outlives this panel.
const ADDED_KEY = "creative-ai-studio.easy-creation-added";

export function readAdded(): Added {
  try {
    const value = JSON.parse(window.localStorage.getItem(ADDED_KEY) ?? "{}") as Partial<Added>;
    const { negative, lora } = value;
    return {
      negative: typeof negative === "string" ? negative : "",
      lora:
        lora &&
        [lora.path, lora.previousPath, lora.previousScale].every((item) => typeof item === "string")
          ? lora
          : null,
    };
  } catch {
    return nothingAdded;
  }
}

export function storeAdded(added: Added): void {
  try {
    window.localStorage.setItem(ADDED_KEY, JSON.stringify(added));
  } catch {
    // Without storage the draft is not kept either.
  }
}

/** Call when a draft's fields are replaced: what is in them now was not added by a character. */
export function forgetReplaced(replacement: { negativePrompt?: unknown; loraPath?: unknown }): void {
  const added = readAdded();
  storeAdded({
    negative: replacement.negativePrompt === undefined ? added.negative : "",
    lora: replacement.loraPath === undefined ? added.lora : null,
  });
}

/** Removes exactly the words that were added; anything edited since stays as it is. */
export function removeNegative(current: string, added: string): string {
  const split = (value: string) => value.split(",").map((part) => part.trim());
  if (!added.trim()) return current;
  const words = split(current);
  const target = split(added);
  // They were added at the end, so the last match is the one to remove.
  for (let start = words.length - target.length; start >= 0; start -= 1) {
    if (target.every((word, index) => words[start + index] === word)) {
      words.splice(start, target.length);
      return words.join(", ");
    }
  }
  return current;
}

export function mergeNegative(current: string, extra: string): string {
  const addition = extra.trim();
  if (!addition || current.includes(addition)) return current;
  return [current.trim(), addition].filter(Boolean).join(", ");
}
