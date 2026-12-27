import type {
  AudioPreset,
  ImagePreset,
  PromptFormSubmitValues,
  SoundEffectPreset,
  VideoPreset,
} from "./promptFormTypes";

/** The clip lengths (seconds) an audio model accepts, from its manifest tags. */
export function audioDurationRange(tags: string[]): [number, number] {
  if (tags.includes("long-form")) return [31, 120];
  if (tags.includes("song")) return [2, 180];
  if (tags.includes("full-length")) return [2, 380];
  return [2, 30];
}

export const defaultPromptFormValues: PromptFormSubmitValues = {
  mediaType: "image",
  modelId: "sdxl",
  outputFormat: "png",
  prompt: "",
  negativePrompt: "",
  imageBriefPurpose: "SNS投稿",
  imageBriefSubject: "",
  imageBriefMood: "やわらかい光",
  width: 1024,
  height: 1024,
  steps: 30,
  guidanceScale: 7.5,
  loraPath: "",
  loraScale: 0.8,
  seed: null,
  variationCount: 1,
  durationSeconds: 8,
  extendStrideSeconds: null,
  bpm: 96,
  mood: "dreamy",
  genre: "electronic",
  instruments: "warm analog synth, soft percussion",
  lyrics: "",
  soundEffect: false,
  structure: "seamless loop",
  temperature: 1,
  topK: 250,
  topP: 0,
  cameraMotion: "push-in",
  visualStyle: "storyboard",
  meshShape: "auto",
  meshDetail: "medium",
  meshSurface: "none",
};

export const imagePresets: ImagePreset[] = [
  {
    name: "アニメ風の人物",
    prompt:
      "anime style, Sakurajima Mai, solo, long straight black hair, purple eyes, blunt bangs, small bunny hair clip, beige cardigan, white shirt, red necktie, grey pleated skirt, black pantyhose, school hallway, soft window light, detailed anime face",
    negativePrompt:
      "bad anatomy, extra fingers, red eyes, blue hair, missing hair clip, text, watermark, blurry, low quality",
  },
  {
    name: "キービジュアル",
    prompt:
      "cinematic key visual, futuristic creative studio, mixed reality control room, glowing screens, large window light, polished hardware, editorial composition, dramatic contrast, highly detailed",
    negativePrompt:
      "flat lighting, bad hands, extra limbs, messy composition, low detail, text, watermark",
  },
];

export const audioPresets: AudioPreset[] = [
  {
    name: "夢見心地なループ",
    prompt: "dreamy ambient synth loop, soft arp, night city glow, floating texture",
    mood: "dreamy",
    genre: "ambient",
    instruments: "soft analog synth, airy pads, gentle arpeggio",
    structure: "seamless loop",
    bpm: 92,
    durationSeconds: 8,
  },
  {
    name: "ノリのいいビート",
    prompt: "energetic electronic loop, punchy bass, bright lead, creative momentum",
    mood: "energetic",
    genre: "electronic",
    instruments: "punchy bass, bright synth lead, electronic drums",
    structure: "intro, build, drop",
    bpm: 122,
    durationSeconds: 10,
  },
  {
    name: "映画風の 1 曲",
    prompt: "cinematic tension cue, restrained opening, emotional rise, decisive ending",
    mood: "dark",
    genre: "cinematic",
    instruments: "low strings, piano, deep percussion, brass swells",
    structure: "intro, development, climax",
    bpm: 84,
    durationSeconds: 12,
  },
];

export const soundEffectPresets: SoundEffectPreset[] = [
  {
    name: "ドアを閉める音",
    prompt: "heavy wooden door slamming shut, deep thud, short room echo, close microphone",
    durationSeconds: 3,
  },
  {
    name: "窓に当たる雨",
    prompt: "steady rain hitting a window, soft distant thunder, indoor field recording",
    durationSeconds: 15,
  },
  {
    name: "レーザーの発射音",
    prompt: "retro sci-fi laser shot, fast falling pitch, bright synthetic zap, dry",
    durationSeconds: 2,
  },
];

export const audioMoodOptions = [
  { value: "dreamy", label: "夢のような" },
  { value: "bright", label: "明るい" },
  { value: "dark", label: "暗い" },
  { value: "energetic", label: "力強い" },
  { value: "gentle", label: "やさしい" },
] as const;

export const audioGenreOptions = [
  { value: "ambient", label: "アンビエント" },
  { value: "electronic", label: "エレクトロニック" },
  { value: "lo-fi hip hop", label: "ローファイ・ヒップホップ" },
  { value: "cinematic", label: "映画音楽" },
  { value: "jazz", label: "ジャズ" },
  { value: "rock", label: "ロック" },
  { value: "orchestral", label: "オーケストラ" },
] as const;

export const audioStructureOptions = [
  { value: "seamless loop", label: "つなぎ目のないループ" },
  { value: "intro, build, drop", label: "導入 / 盛り上げ / ドロップ" },
  {
    value: "intro, development, climax",
    label: "導入 / 展開 / クライマックス",
  },
  { value: "ambient bed", label: "背景の音" },
  { value: "full cue with a clear ending", label: "終わりのある 1 曲" },
] as const;

export const videoPresets: VideoPreset[] = [
  {
    name: "雰囲気リール",
    prompt:
      "cinematic storyboard, night drive through neon city, reflective asphalt, elevated camera, bold contrast",
    negativePrompt: "low motion, flat composition, cluttered frame",
    width: 576,
    height: 320,
    durationSeconds: 4,
    cameraMotion: "push-in",
    visualStyle: "storyboard",
  },
  {
    name: "ブランドのオープニング",
    prompt:
      "editorial motion board, premium product reveal, clean geometry, strong center framing, warm accent glow",
    negativePrompt: "chaotic movement, muddy lighting, text overlays",
    width: 640,
    height: 360,
    durationSeconds: 5,
    cameraMotion: "orbit",
    visualStyle: "editorial-board",
  },
];

export const imageFormatPresets = [
  { value: "square", label: "正方形 1:1", width: 1024, height: 1024 },
  { value: "portrait", label: "縦長 4:5", width: 832, height: 1024 },
  { value: "landscape", label: "横長 4:3", width: 1024, height: 768 },
  { value: "wide", label: "ワイド 16:9", width: 1344, height: 768 },
] as const;

/** Shapes the no-weights procedural 3D runtime can build ("auto" reads the prompt). */
export const meshShapeOptions: { value: string; label: string }[] = [
  { value: "auto", label: "プロンプトから選ぶ" },
  { value: "box", label: "箱" },
  { value: "sphere", label: "球" },
  { value: "cylinder", label: "円柱" },
  { value: "cone", label: "円錐" },
  { value: "torus", label: "ドーナツ型" },
  { value: "crystal", label: "結晶" },
];

/** Surfaces the 3D runtime draws itself, without an AI model. */
export const meshSurfaceOptions: { value: string; label: string }[] = [
  { value: "none", label: "色だけ" },
  { value: "brick", label: "レンガ" },
  { value: "stone", label: "石" },
  { value: "wood", label: "木" },
  { value: "metal", label: "金属" },
  { value: "grass", label: "草" },
  { value: "fabric", label: "布" },
];

export const meshDetailOptions: { value: string; label: string }[] = [
  { value: "low", label: "粗い（軽い）" },
  { value: "medium", label: "ふつう" },
  { value: "high", label: "細かい" },
];
