import { requestJson } from "../studioClient";
import { productionImagePresets, type ImagePresetSpec } from "./imagePresets";
import fox from "../assets/showcase/fox.webp";
import girl from "../assets/showcase/girl.webp";
import whale from "../assets/showcase/whale.webp";

/**
 * A look the user picks by picture. The built-in ones are the production presets; the user's
 * own are copies of them, kept as `style` entries in the bible so they move with the data.
 */
export type ImageStyle = ImagePresetSpec & {
  /** Sample picture; only an illustration of the look, never sent anywhere. */
  picture?: string;
  /** The built-in style it goes back to; its picture is reused for copies. */
  basedOn?: string;
  /** Set on the user's own styles only. */
  entryId?: string;
};

type StyleEntry = {
  id: string;
  name: string;
  prompt_fragment: string;
  negative_fragment: string;
  attributes: Record<string, string>;
};

const pictures: Record<string, string> = { portrait: fox, anime: girl, cinematic: whale };

export const builtInImageStyles: readonly ImageStyle[] = productionImagePresets.map((preset) => ({
  ...preset,
  basedOn: preset.id,
  picture: pictures[preset.id],
}));

function readNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return value !== undefined && value.trim() !== "" && Number.isFinite(parsed) ? parsed : fallback;
}

/** A style made outside this screen has no numbers of its own; `fallback` fills them. */
function fromEntry(entry: StyleEntry): ImageStyle {
  const { attributes } = entry;
  const base =
    builtInImageStyles.find((style) => style.id === attributes.based_on) ?? builtInImageStyles[1];
  return {
    id: entry.id,
    entryId: entry.id,
    name: entry.name,
    intent: "",
    modelId: attributes.model_id ?? base.modelId,
    promptAdditions: entry.prompt_fragment,
    negativePrompt: entry.negative_fragment,
    width: readNumber(attributes.width, base.width),
    height: readNumber(attributes.height, base.height),
    steps: readNumber(attributes.steps, base.steps),
    guidanceScale: readNumber(attributes.guidance_scale, base.guidanceScale),
    basedOn: attributes.based_on,
    picture: attributes.based_on ? pictures[attributes.based_on] : undefined,
  };
}

function toFields(style: ImageStyle) {
  return {
    name: style.name.trim(),
    prompt_fragment: style.promptAdditions.trim(),
    negative_fragment: style.negativePrompt.trim(),
    attributes: {
      model_id: style.modelId,
      width: String(style.width),
      height: String(style.height),
      steps: String(style.steps),
      guidance_scale: String(style.guidanceScale),
      ...(style.basedOn ? { based_on: style.basedOn } : {}),
    },
  };
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export async function fetchImageStyles(): Promise<ImageStyle[]> {
  const { items } = await requestJson<{ items: StyleEntry[] }>("/bible?kind=style");
  return items.filter((entry) => entry.prompt_fragment.trim()).map(fromEntry);
}

export async function saveImageStyle(style: ImageStyle): Promise<ImageStyle> {
  const fields = toFields(style);
  return fromEntry(
    style.entryId
      ? await requestJson<StyleEntry>(
          `/bible/${encodeURIComponent(style.entryId)}`,
          json("PATCH", fields),
        )
      : await requestJson<StyleEntry>("/bible", json("POST", { kind: "style", ...fields })),
  );
}

export function deleteImageStyle(entryId: string): Promise<void> {
  return requestJson(`/bible/${encodeURIComponent(entryId)}`, { method: "DELETE" });
}
