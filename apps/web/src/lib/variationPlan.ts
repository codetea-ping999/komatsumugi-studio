import { requestJson } from "../studioClient";
import { readStoredHelperKey } from "./promptOrganizer";

export type VariationPlan = {
  look: string;
  prompt: string;
  /** null when the image was made without a LoRA. */
  lora_scale: number | null;
  used_helper: boolean;
};

/** Names for the looks in core/prompting/variation.py. */
export const lookLabels: Record<string, string> = {
  twilight: "斜めから、夕暮れの青い光",
  morning: "上から見下ろす、朝のやわらかい光",
  backlight: "下から見上げる、金色の逆光",
  sidelight: "左右非対称の構図、横からのやわらかい光",
};

/** The model picked under "構図を整える", or null: none is used without that choice. */
export function chosenHelper(): { server_id: string; model: string } | null {
  const [serverId, ...model] = readStoredHelperKey().split("|");
  return model.length > 0 ? { server_id: serverId, model: model.join("|") } : null;
}

export function fetchVariationPlan(
  assetId: string,
  avoid: string | undefined,
  helper: ReturnType<typeof chosenHelper>,
): Promise<VariationPlan> {
  return requestJson(`/gallery/${encodeURIComponent(assetId)}/variation-plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ avoid: avoid ?? null, helper }),
  });
}
