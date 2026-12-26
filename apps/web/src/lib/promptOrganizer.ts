import { requestJson } from "../studioClient";

/**
 * Framing choices for the image form. The values are the ones
 * core/prompting/framing.py turns into English; an empty value leaves the axis
 * to the image model.
 */
export type FramingAxis = "people" | "shot" | "angle" | "placement";

export type Framing = Partial<Record<FramingAxis, string>>;

export const framingAxes: ReadonlyArray<{
  axis: FramingAxis;
  label: string;
  options: ReadonlyArray<{ value: string; label: string }>;
}> = [
  {
    axis: "shot",
    label: "写す範囲",
    options: [
      { value: "face", label: "顔のアップ" },
      { value: "bust", label: "胸から上" },
      { value: "waist", label: "腰から上" },
      { value: "full", label: "全身" },
      { value: "wide", label: "引き（風景を広く）" },
    ],
  },
  {
    axis: "angle",
    label: "カメラの向き",
    options: [
      { value: "eye", label: "目の高さ" },
      { value: "low", label: "下から見上げる" },
      { value: "high", label: "上から見下ろす" },
      { value: "overhead", label: "真上から" },
      { value: "side", label: "真横から" },
      { value: "back", label: "後ろ姿" },
    ],
  },
  {
    axis: "placement",
    label: "主役の位置",
    options: [
      { value: "center", label: "中央" },
      { value: "left", label: "左寄せ（右に余白）" },
      { value: "right", label: "右寄せ（左に余白）" },
    ],
  },
  {
    axis: "people",
    label: "人数",
    options: [
      { value: "none", label: "人なし" },
      { value: "one", label: "1人だけ" },
      { value: "two", label: "2人" },
    ],
  },
];

export type PromptHelper = { serverId: string; serverName: string; model: string };

export type OrganizedPrompt = {
  prompt: string;
  negative_prompt: string;
  summary_ja: string;
  warnings: string[];
};

export async function fetchPromptHelpers(): Promise<PromptHelper[]> {
  const { servers } = await requestJson<{
    servers: Array<{ id: string; name: string; models: string[] }>;
  }>("/prompts/helpers");
  return servers.flatMap((server) =>
    server.models.map((model) => ({ serverId: server.id, serverName: server.name, model })),
  );
}

export function organizePrompt(input: {
  prompt: string;
  negativePrompt: string;
  modelId: string;
  framing: Framing;
  helper: PromptHelper | null;
}): Promise<OrganizedPrompt> {
  return requestJson<OrganizedPrompt>("/prompts/organize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: input.prompt,
      negative_prompt: input.negativePrompt,
      model_id: input.modelId || null,
      framing: input.framing,
      helper: input.helper
        ? { server_id: input.helper.serverId, model: input.helper.model }
        : null,
    }),
  });
}

/** Identifies a helper in the select and in this browser's storage. */
export function helperKey(helper: PromptHelper): string {
  return `${helper.serverId}|${helper.model}`;
}

/** llama.cpp reports a model as the path of its file; the file name is enough. */
export function helperLabel(helper: PromptHelper): string {
  const name = /\.gguf$/i.test(helper.model)
    ? (helper.model.split(/[\\/]/).pop() ?? helper.model)
    : helper.model;
  return `${name}（${helper.serverName}）`;
}

const HELPER_KEY = "creative-ai-studio.prompt-helper";

export function readStoredHelperKey(): string {
  try {
    return window.localStorage.getItem(HELPER_KEY) ?? "";
  } catch {
    return "";
  }
}

export function storeHelperKey(key: string): void {
  try {
    window.localStorage.setItem(HELPER_KEY, key);
  } catch {
    // Without storage the first model found is used next time.
  }
}
