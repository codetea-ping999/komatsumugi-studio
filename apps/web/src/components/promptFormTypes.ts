import type { ReactNode } from "react";
import type { ModelDownloadOffer } from "../lib/modelDownloads";

export type MediaType = "image" | "audio" | "video" | "3d";

export type ModelOption = {
  id: string;
  displayName: string;
  defaultParams: Record<string, unknown>;
  tags: string[];
  /** Manifest task, e.g. "text-to-music", "text-to-speech" or "text-to-sound-effect". */
  taskType?: string;
  isAvailable: boolean;
  isDefault: boolean;
  runtimeStatus: string;
  /** Installs the optional Python packages this model still needs. */
  setupCommand?: string | null;
  availabilityMessage: string;
  installPath: string;
  supportsLocalInstall: boolean;
  /** False when the model's pipeline (e.g. FLUX) cannot apply a negative prompt. */
  supportsNegativePrompt?: boolean;
  /** Present when the Setup screen can download the model after the user accepts its licence. */
  download?: ModelDownloadOffer | null;
};

export type LoraOption = {
  id: string;
  displayName: string;
  path: string;
  relativePath: string;
};

export type PromptFormState = {
  modelId: string;
  outputFormat: string;
  prompt: string;
  negativePrompt: string;
  imageBriefPurpose: string;
  imageBriefSubject: string;
  imageBriefMood: string;
  width: string;
  height: string;
  steps: string;
  guidanceScale: string;
  loraPath: string;
  loraScale: string;
  seed: string;
  variationCount: string;
  durationSeconds: string;
  extendStrideSeconds: string;
  bpm: string;
  mood: string;
  genre: string;
  instruments: string;
  structure: string;
  temperature: string;
  topK: string;
  topP: string;
  cameraMotion: string;
  visualStyle: string;
  meshShape: string;
  meshDetail: string;
  soundEffect: string;
  audioTask: string;
  voice: string;
  speechSpeed: string;
};

export type PromptFormSubmitValues = {
  mediaType: MediaType;
  modelId: string;
  outputFormat: string;
  prompt: string;
  negativePrompt: string;
  imageBriefPurpose: string;
  imageBriefSubject: string;
  imageBriefMood: string;
  width: number;
  height: number;
  steps: number;
  guidanceScale: number;
  loraPath: string;
  loraScale: number;
  seed: number | null;
  variationCount: number;
  durationSeconds: number;
  extendStrideSeconds: number | null;
  bpm: number;
  mood: string;
  genre: string;
  instruments: string;
  structure: string;
  temperature: number;
  topK: number;
  topP: number;
  cameraMotion: string;
  visualStyle: string;
  meshShape: string;
  meshDetail: string;
  soundEffect: string;
  /** What the audio form makes; empty until the user chooses, see lib/audioTasks. */
  audioTask: string;
  voice: string;
  speechSpeed: number;
};

export type LocalModelInstallOptions = {
  sourcePath?: string;
  replace?: boolean;
};

/** "picking": waiting for the user in the OS folder dialog; "installing": copying. */
export type LocalModelInstallPhase = "picking" | "installing";

export type LocalModelInstallOutcome =
  | { status: "installed"; message: string }
  | { status: "cancelled" }
  | { status: "needs_replace"; message: string; sourcePath: string }
  | { status: "error"; message: string };

export type PromptFormProps = {
  formId?: string;
  mediaType?: MediaType;
  modelOptions?: ModelOption[];
  loraOptions?: LoraOption[];
  initialValues?: Partial<PromptFormSubmitValues>;
  submitLabel?: string;
  disabled?: boolean;
  canSubmit?: boolean;
  statusMessage?: string | null;
  onSubmit?: (values: PromptFormSubmitValues) => void;
  onDraftChange?: (values: Partial<PromptFormSubmitValues>) => void;
  /** Jump from the action bar to the running or finished job. */
  resultLink?: { label: string; onClick: () => void };
  /** What to show on the audio form when the chosen task has no usable model. */
  renderMissingModels?: (models: ModelOption[]) => ReactNode;
};

export type ImagePreset = {
  name: string;
  prompt: string;
  negativePrompt: string;
};

export type AudioPreset = {
  name: string;
  prompt: string;
  mood: string;
  genre: string;
  instruments: string;
  structure: string;
  bpm: number;
  durationSeconds: number;
};

export type VideoPreset = {
  name: string;
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  durationSeconds: number;
  cameraMotion: string;
  visualStyle: string;
};

export type ControlMode = "quick" | "advanced";

export type ModelInstallGuide = {
  label: string;
  url: string;
  note: string;
};
