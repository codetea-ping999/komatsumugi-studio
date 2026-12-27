import {
  audioTaskOf,
  audioTasks,
  listsVoicesFromEngine,
  modelVoices,
  preferredAudioModel,
  preferredModel as pickPreferredModel,
  resolveVoice,
  voiceLabel,
  voiceMismatchNote,
  type AudioTask,
} from "../lib/audioTasks";
import { useEngineVoices } from "../hooks/useEngineVoices";
import { groupByCharacter, resolveEngineVoice } from "../lib/engineVoices";
import { isPlaceholderModel, placeholderNote } from "../lib/placeholderModels";
import { needsEnglishPrompt } from "../lib/promptLanguage";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  audioGenreOptions,
  audioMoodOptions,
  audioPresets,
  audioStructureOptions,
  defaultPromptFormValues,
  imageFormatPresets,
  imagePresets,
  meshDetailOptions,
  meshShapeOptions,
  soundEffectOptions,
  videoPresets,
} from "./promptFormConfig";
import type {
  AudioPreset,
  ControlMode,
  ImagePreset,
  MediaType,
  PromptFormProps,
  PromptFormState,
  PromptFormSubmitValues,
  VideoPreset,
} from "./promptFormTypes";
import { PromptOrganizer } from "./PromptOrganizer";
import { useT } from "../i18n";
import {
  applyPresetPrompt,
  productionImagePresets,
  type ImagePresetSpec,
} from "../lib/imagePresets";

export type {
  LoraOption,
  MediaType,
  ModelOption,
  PromptFormProps,
  PromptFormSubmitValues,
} from "./promptFormTypes";

const defaultValues = defaultPromptFormValues;

function hasOption(
  options: ReadonlyArray<{ value: string }>,
  value: string,
): boolean {
  return options.some((option) => option.value === value);
}

function createInitialState(
  initialValues?: Partial<PromptFormSubmitValues>,
): PromptFormState {
  const merged = { ...defaultValues, ...initialValues };

  return {
    modelId: merged.modelId,
    outputFormat: merged.outputFormat,
    prompt: merged.prompt,
    negativePrompt: merged.negativePrompt,
    imageBriefPurpose: merged.imageBriefPurpose,
    imageBriefSubject: merged.imageBriefSubject,
    imageBriefMood: merged.imageBriefMood,
    width: String(merged.width),
    height: String(merged.height),
    steps: String(merged.steps),
    guidanceScale: String(merged.guidanceScale),
    loraPath: merged.loraPath,
    loraScale: String(merged.loraScale),
    seed: merged.seed === null ? "" : String(merged.seed),
    variationCount: String(merged.variationCount),
    durationSeconds: String(merged.durationSeconds),
    extendStrideSeconds:
      merged.extendStrideSeconds === null ? "" : String(merged.extendStrideSeconds),
    bpm: String(merged.bpm),
    mood: merged.mood,
    genre: merged.genre,
    instruments: merged.instruments,
    structure: merged.structure,
    temperature: String(merged.temperature),
    topK: String(merged.topK),
    topP: String(merged.topP),
    cameraMotion: merged.cameraMotion,
    visualStyle: merged.visualStyle,
    meshShape: merged.meshShape,
    meshDetail: merged.meshDetail,
    soundEffect: merged.soundEffect,
    audioTask: merged.audioTask,
    voice: merged.voice,
    speechSpeed: String(merged.speechSpeed),
  };
}

function parseRequiredInteger(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseRequiredFloat(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** The API accepts 0.5 to 2; a half-typed value must not fail the job. */
function parseSpeechSpeed(value: string): number {
  return Math.min(2, Math.max(0.5, parseRequiredFloat(value, defaultValues.speechSpeed)));
}

function parseOptionalInteger(value: string): number | null {
  if (value.trim() === "") {
    return null;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function serializeDraft(
  mediaType: MediaType,
  formValues: PromptFormState,
): Partial<PromptFormSubmitValues> {
  return {
    mediaType,
    modelId: formValues.modelId,
    outputFormat: formValues.outputFormat,
    prompt: formValues.prompt,
    negativePrompt: formValues.negativePrompt,
    imageBriefPurpose: formValues.imageBriefPurpose,
    imageBriefSubject: formValues.imageBriefSubject,
    imageBriefMood: formValues.imageBriefMood,
    width: parseRequiredInteger(formValues.width, defaultValues.width),
    height: parseRequiredInteger(formValues.height, defaultValues.height),
    steps: parseRequiredInteger(formValues.steps, defaultValues.steps),
    guidanceScale: parseRequiredFloat(
      formValues.guidanceScale,
      defaultValues.guidanceScale,
    ),
    loraPath: formValues.loraPath.trim(),
    loraScale: parseRequiredFloat(formValues.loraScale, defaultValues.loraScale),
    seed: parseOptionalInteger(formValues.seed),
    variationCount: parseRequiredInteger(
      formValues.variationCount,
      defaultValues.variationCount,
    ),
    durationSeconds: parseRequiredInteger(
      formValues.durationSeconds,
      defaultValues.durationSeconds,
    ),
    extendStrideSeconds: parseOptionalInteger(formValues.extendStrideSeconds),
    bpm: parseRequiredInteger(formValues.bpm, defaultValues.bpm),
    mood: formValues.mood,
    genre: formValues.genre,
    instruments: formValues.instruments,
    structure: formValues.structure,
    temperature: parseRequiredFloat(
      formValues.temperature,
      defaultValues.temperature,
    ),
    topK: parseRequiredInteger(formValues.topK, defaultValues.topK),
    topP: parseRequiredFloat(formValues.topP, defaultValues.topP),
    cameraMotion: formValues.cameraMotion,
    visualStyle: formValues.visualStyle,
    meshShape: formValues.meshShape,
    meshDetail: formValues.meshDetail,
    soundEffect: formValues.soundEffect,
    audioTask: formValues.audioTask,
    voice: formValues.voice,
    speechSpeed: parseSpeechSpeed(formValues.speechSpeed),
  };
}

/**
 * What the brief's buttons mean to an image model. The models read English, and
 * a literal "social post" would draw a screenshot of an app.
 */
const briefPhrases: Record<string, string> = {
  "SNS投稿": "clear focal point, simple background",
  "キャラクター": "character illustration",
  "商品イメージ": "product photography, clean background",
  "YouTube サムネイル": "bold composition, high contrast, clear focal point",
  "自由入力": "",
  "やわらかい光": "soft light",
  "明るくクリーン": "bright and clean lighting",
  "映画のような光": "cinematic lighting",
  "落ち着いたトーン": "calm muted tones",
};

function buildSimpleImagePrompt(formValues: PromptFormState): string {
  const phrase = (choice: string) => briefPhrases[choice] ?? choice;
  return [
    formValues.imageBriefSubject.trim(),
    phrase(formValues.imageBriefPurpose),
    phrase(formValues.imageBriefMood),
  ]
    .filter(Boolean)
    .join(", ");
}

function resolveImageFormatPreset(width: number, height: number): string {
  const matchedPreset = imageFormatPresets.find(
    (preset) => preset.width === width && preset.height === height,
  );
  return matchedPreset?.value ?? "custom";
}

export function PromptForm({
  formId,
  mediaType = "image",
  modelOptions: allModelOptions = [],
  loraOptions = [],
  initialValues,
  submitLabel,
  disabled = false,
  canSubmit = true,
  statusMessage = null,
  onSubmit,
  onDraftChange,
  resultLink,
  renderMissingModels,
}: PromptFormProps) {
  const t = useT();
  const formRef = useRef<HTMLFormElement>(null);
  const [promptMissing, setPromptMissing] = useState(false);
  const [formValues, setFormValues] = useState<PromptFormState>(() =>
    createInitialState(initialValues),
  );
  const [controlMode, setControlMode] = useState<ControlMode>("quick");
  // The chosen model says what the audio form makes. Without one, the user's
  // choice does, so a task with no model still opens and can say what it needs.
  const chosenAudioModel =
    mediaType === "audio"
      ? allModelOptions.find((option) => option.id === formValues.modelId && option.isAvailable)
      : undefined;
  const audioTask: AudioTask | null =
    mediaType !== "audio"
      ? null
      : chosenAudioModel
        ? audioTaskOf(chosenAudioModel)
        : (audioTasks.find((task) => task.value === formValues.audioTask)?.value ??
          // Models just arrived and none is picked yet: show the task about to be
          // picked, so the prompt field is not replaced while someone is typing.
          audioTaskOf(preferredAudioModel(allModelOptions, "")));
  const modelOptions = audioTask
    ? allModelOptions.filter((option) => audioTaskOf(option) === audioTask)
    : allModelOptions;
  const showsAudioSwitch = mediaType === "audio" && allModelOptions.length > 0;
  const audioTaskMissing =
    showsAudioSwitch && !modelOptions.some((option) => option.isAvailable);
  const negativePromptUnsupported =
    mediaType === "image" &&
    modelOptions.find((option) => option.id === formValues.modelId)?.supportsNegativePrompt ===
      false;
  const renderNegativePromptNote = () =>
    negativePromptUnsupported ? (
      <small
        id="negative-prompt-unsupported"
        className="field-help field-group--full"
        role="note"
      >
        {t(
          "このモデル（{model}）は避けたい要素に対応していないため、入力しても生成には使われません。",
          { model: formValues.modelId },
        )}
      </small>
    ) : null;
  const [activeImagePreset, setActiveImagePreset] = useState<{
    preset: ImagePresetSpec;
    modelFallback: boolean;
  } | null>(null);
  const availableModelCount = modelOptions.filter((option) => option.isAvailable).length;
  const unavailableModelCount = modelOptions.length - availableModelCount;
  const unavailableModels = modelOptions.filter((option) => !option.isAvailable);
  const selectedModel = modelOptions.find(
    (option) => option.id === formValues.modelId,
  );
  const isLongFormAudio =
    mediaType === "audio" && Boolean(selectedModel?.tags.includes("long-form"));
  const isSpeech = audioTask === "text-to-speech";
  const isSoundEffect = audioTask === "text-to-sound-effect";
  const voices = isSpeech ? modelVoices(selectedModel) : [];
  const hasEngineVoices = isSpeech && listsVoicesFromEngine(selectedModel);
  const engineVoices = useEngineVoices(
    hasEngineVoices && selectedModel?.isAvailable ? selectedModel.id : "",
  );
  const engineVoiceList = engineVoices.list?.voices ?? [];
  const voice = hasEngineVoices
    ? resolveEngineVoice(engineVoices.list, engineVoices.failed, formValues.voice)
    : isSpeech
      ? resolveVoice(selectedModel, formValues.voice)
      : "";
  const voiceNote = isSpeech ? voiceMismatchNote(voice, formValues.prompt) : null;
  const promptErrorId = `${formId ?? "prompt-form"}-prompt-error`;
  const imageFormatValue = resolveImageFormatPreset(
    parseRequiredInteger(formValues.width, defaultValues.width),
    parseRequiredInteger(formValues.height, defaultValues.height),
  );

  useEffect(() => {
    onDraftChange?.(serializeDraft(mediaType, formValues));
  }, [formValues, mediaType, onDraftChange]);

  useEffect(() => {
    // Not discovered yet: a restored draft must keep the model it was saved with.
    if (allModelOptions.length === 0) {
      return;
    }
    const selectedModel = allModelOptions.find((option) => option.id === formValues.modelId);
    if (selectedModel?.isAvailable) {
      if (mediaType === "audio") {
        const longForm = selectedModel.tags.includes("long-form");
        const duration = Number.parseInt(formValues.durationSeconds, 10);
        const minimum = longForm ? 31 : 2;
        const maximum = longForm ? 120 : 30;
        const stride = Number.parseInt(formValues.extendStrideSeconds, 10);
        const invalidDuration =
          !Number.isFinite(duration) || duration < minimum || duration > maximum;
        const invalidStride =
          longForm && (!Number.isFinite(stride) || stride < 5 || stride > 29);
        if (invalidDuration || invalidStride || (!longForm && formValues.extendStrideSeconds)) {
          setFormValues((current) => ({
            ...current,
            durationSeconds: invalidDuration
              ? String(selectedModel.defaultParams.duration_seconds ?? minimum)
              : current.durationSeconds,
            extendStrideSeconds: longForm
              ? invalidStride
                ? String(selectedModel.defaultParams.extend_stride_seconds ?? 18)
                : current.extendStrideSeconds
              : "",
          }));
        }
      }
      return;
    }

    // The built-in sound effects are always there; a placed music or speech model wins.
    const preferredModel =
      mediaType === "audio"
        ? preferredAudioModel(allModelOptions, formValues.audioTask)
        : pickPreferredModel(allModelOptions);
    const nextModelId = preferredModel?.id ?? "";
    if (nextModelId === formValues.modelId) {
      return;
    }

    setFormValues((current) => ({
      ...current,
      modelId: nextModelId,
      durationSeconds:
        typeof preferredModel?.defaultParams.duration_seconds === "number"
          ? String(preferredModel.defaultParams.duration_seconds)
          : current.durationSeconds,
      extendStrideSeconds:
        preferredModel?.tags.includes("long-form") &&
        typeof preferredModel.defaultParams.extend_stride_seconds === "number"
          ? String(preferredModel.defaultParams.extend_stride_seconds)
          : "",
    }));
  }, [allModelOptions, formValues.audioTask, formValues.modelId, mediaType]);

  const setFieldValue = <K extends keyof PromptFormState>(
    field: K,
    value: PromptFormState[K],
  ) => {
    setFormValues((current) => ({
      ...current,
      [field]: value,
    }));
  };

  const applySimpleBrief = () => {
    setFieldValue("prompt", buildSimpleImagePrompt(formValues));
  };

  const applyProductionImagePreset = (preset: ImagePresetSpec) => {
    const presetModel = modelOptions.find(
      (option) => option.id === preset.modelId && option.isAvailable,
    );
    // Without a model list (tests, early render) the preset model is used as-is; with a list,
    // an unplaced preset model keeps the current model so the job can still run.
    const useCurrentModel = modelOptions.length > 0 && !presetModel;
    setFormValues((current) => ({
      ...current,
      modelId: useCurrentModel ? current.modelId : preset.modelId,
      // An empty prompt falls back to the simple brief, as submit does, so the subject
      // typed into the brief is kept when a preset adds its style words.
      prompt: applyPresetPrompt(
        current.prompt.trim() ||
          (current.imageBriefSubject.trim() ? buildSimpleImagePrompt(current) : ""),
        preset,
      ),
      negativePrompt: preset.negativePrompt,
      width: String(preset.width),
      height: String(preset.height),
      steps: String(preset.steps),
      guidanceScale: String(preset.guidanceScale),
      loraScale:
        preset.loraScale !== undefined && current.loraPath.trim()
          ? String(preset.loraScale)
          : current.loraScale,
    }));
    setActiveImagePreset({ preset, modelFallback: useCurrentModel });
  };

  const applyImagePreset = (preset: ImagePreset) => {
    setFormValues((current) => ({
      ...current,
      prompt: preset.prompt,
      negativePrompt: preset.negativePrompt,
    }));
  };

  const applyAudioPreset = (preset: AudioPreset) => {
    setFormValues((current) => ({
      ...current,
      prompt: preset.prompt,
      mood: preset.mood,
      genre: preset.genre,
      instruments: preset.instruments,
      structure: preset.structure,
      bpm: String(preset.bpm),
      durationSeconds: isLongFormAudio
        ? current.durationSeconds
        : String(preset.durationSeconds),
    }));
  };

  const applyVideoPreset = (preset: VideoPreset) => {
    setFormValues((current) => ({
      ...current,
      prompt: preset.prompt,
      negativePrompt: preset.negativePrompt,
      width: String(preset.width),
      height: String(preset.height),
      durationSeconds: String(preset.durationSeconds),
      cameraMotion: preset.cameraMotion,
      visualStyle: preset.visualStyle,
    }));
  };

  const handleModelChange = (modelId: string) => {
    const selectedModel = allModelOptions.find((option) => option.id === modelId);
    setActiveImagePreset((current) =>
      current ? { ...current, modelFallback: false } : current,
    );
    setFormValues((current) => ({
      ...current,
      modelId,
      // A LoRA for the previous base must not ride along silently.
      loraPath: mediaType === "image" && modelId !== current.modelId ? "" : current.loraPath,
      outputFormat:
        typeof selectedModel?.defaultParams.output_format === "string"
          ? selectedModel.defaultParams.output_format
          : mediaType === "video"
            ? "gif"
            : current.outputFormat,
      width:
        typeof selectedModel?.defaultParams.width === "number"
          ? String(selectedModel.defaultParams.width)
          : current.width,
      height:
        typeof selectedModel?.defaultParams.height === "number"
          ? String(selectedModel.defaultParams.height)
          : current.height,
      steps:
        typeof selectedModel?.defaultParams.steps === "number"
          ? String(selectedModel.defaultParams.steps)
          : current.steps,
      guidanceScale:
        typeof selectedModel?.defaultParams.guidance_scale === "number"
          ? String(selectedModel.defaultParams.guidance_scale)
          : current.guidanceScale,
      durationSeconds:
        typeof selectedModel?.defaultParams.duration_seconds === "number"
          ? String(selectedModel.defaultParams.duration_seconds)
          : current.durationSeconds,
      extendStrideSeconds:
        selectedModel?.tags.includes("long-form") &&
        typeof selectedModel.defaultParams.extend_stride_seconds === "number"
          ? String(selectedModel.defaultParams.extend_stride_seconds)
          : "",
      temperature:
        typeof selectedModel?.defaultParams.temperature === "number"
          ? String(selectedModel.defaultParams.temperature)
          : current.temperature,
      topK:
        typeof selectedModel?.defaultParams.top_k === "number"
          ? String(selectedModel.defaultParams.top_k)
          : current.topK,
      topP:
        typeof selectedModel?.defaultParams.top_p === "number"
          ? String(selectedModel.defaultParams.top_p)
          : current.topP,
      cameraMotion:
        typeof selectedModel?.defaultParams.camera_motion === "string"
          ? selectedModel.defaultParams.camera_motion
          : current.cameraMotion,
      visualStyle:
        typeof selectedModel?.defaultParams.visual_style === "string"
          ? selectedModel.defaultParams.visual_style
          : current.visualStyle,
      meshShape:
        typeof selectedModel?.defaultParams.shape === "string"
          ? selectedModel.defaultParams.shape
          : current.meshShape,
      meshDetail:
        typeof selectedModel?.defaultParams.detail === "string"
          ? selectedModel.defaultParams.detail
          : current.meshDetail,
    }));
  };

  const changeAudioTask = (task: AudioTask) => {
    const nextModel = preferredAudioModel(allModelOptions, task);
    setPromptMissing(false);
    if (nextModel && nextModel.id !== formValues.modelId) {
      handleModelChange(nextModel.id);
    }
    setFormValues((current) => ({
      ...current,
      audioTask: task,
      modelId: nextModel?.id ?? "",
    }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The keyboard shortcut reaches this even while the button is disabled.
    if (disabled || !canSubmit || audioTaskMissing) {
      return;
    }

    const usesSimpleBrief = mediaType === "image" && controlMode === "quick";
    const simpleImagePrompt =
      usesSimpleBrief && formValues.imageBriefSubject.trim()
        ? buildSimpleImagePrompt(formValues)
        : "";
    // The kind says everything an effect needs, so its label stands in for a name.
    const soundEffectName = isSoundEffect
      ? t(
          soundEffectOptions.find((option) => option.value === formValues.soundEffect)?.label ??
            formValues.soundEffect,
        )
      : "";
    if (!formValues.prompt.trim() && !simpleImagePrompt && !soundEffectName) {
      setPromptMissing(true);
      formRef.current
        ?.querySelector<HTMLElement>(
          usesSimpleBrief ? "[name=imageBriefSubject]" : "[name=prompt]",
        )
        ?.focus();
      return;
    }
    setPromptMissing(false);

    onSubmit?.({
      mediaType,
      modelId: formValues.modelId,
      outputFormat: formValues.outputFormat,
      prompt: formValues.prompt.trim() || simpleImagePrompt || soundEffectName,
      negativePrompt: formValues.negativePrompt,
      imageBriefPurpose: formValues.imageBriefPurpose,
      imageBriefSubject: formValues.imageBriefSubject,
      imageBriefMood: formValues.imageBriefMood,
      width: parseRequiredInteger(formValues.width, defaultValues.width),
      height: parseRequiredInteger(formValues.height, defaultValues.height),
      steps: parseRequiredInteger(formValues.steps, defaultValues.steps),
      guidanceScale: parseRequiredFloat(
        formValues.guidanceScale,
        defaultValues.guidanceScale,
      ),
      loraPath: formValues.loraPath.trim(),
      loraScale: parseRequiredFloat(formValues.loraScale, defaultValues.loraScale),
      seed: parseOptionalInteger(formValues.seed),
      variationCount: parseRequiredInteger(
        formValues.variationCount,
        defaultValues.variationCount,
      ),
      durationSeconds: parseRequiredInteger(
        formValues.durationSeconds,
        defaultValues.durationSeconds,
      ),
      extendStrideSeconds: isLongFormAudio
        ? parseRequiredInteger(formValues.extendStrideSeconds, 18)
        : null,
      bpm: parseRequiredInteger(formValues.bpm, defaultValues.bpm),
      mood: formValues.mood,
      genre: formValues.genre,
      instruments: formValues.instruments.trim(),
      structure: formValues.structure,
      temperature: parseRequiredFloat(
        formValues.temperature,
        defaultValues.temperature,
      ),
      topK: parseRequiredInteger(formValues.topK, defaultValues.topK),
      topP: parseRequiredFloat(formValues.topP, defaultValues.topP),
      cameraMotion: formValues.cameraMotion,
      visualStyle: formValues.visualStyle,
      meshShape: formValues.meshShape,
      meshDetail: formValues.meshDetail,
      soundEffect: formValues.soundEffect,
      audioTask: formValues.audioTask,
      voice,
      speechSpeed: parseSpeechSpeed(formValues.speechSpeed),
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (
      event.key === "Enter" &&
      (event.metaKey || event.ctrlKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  };

  // Only the quick image form can generate from the subject alone.
  const subjectStandsIn =
    mediaType === "image" &&
    controlMode === "quick" &&
    Boolean(formValues.imageBriefSubject.trim());
  const showPromptError = promptMissing && !formValues.prompt.trim() && !subjectStandsIn;
  const renderPromptError = () =>
    showPromptError ? (
      <small id={promptErrorId} className="field-error" role="alert">
        {mediaType === "image" && controlMode === "quick"
          ? t("「主役・内容」か「プロンプト」のどちらかを入力してください。")
          : isSpeech
            ? t("読み上げる文章を入力してください。")
            : t("プロンプトを入力してください。")}
      </small>
    ) : null;

  const renderPromptSection = () => (
    <section className="form-section">
      <div className="form-section__header">
        <div>
          <h3>{t("プロンプト")}</h3>
          <p>
            {mediaType === "image"
              ? t("細かな設定の前に、まず主役を言葉で決めます")
              : isSpeech
                ? t("書いた文章をそのまま読み上げます")
              : mediaType === "audio"
                ? t("細かな設定の前に、まず雰囲気を言葉で決めます")
                : mediaType === "3d"
                  ? t("細かな設定の前に、まず作りたい立体を言葉で決めます")
                  : t("細かな設定の前に、まず見せたい場面を言葉で決めます")}
          </p>
        </div>
      </div>

      <label className="field-group field-group--full">
        <span>{t("プロンプト")}</span>
        <textarea
          name="prompt"
          rows={controlMode === "quick" ? 4 : 5}
          placeholder={
            mediaType === "image"
              ? t("作りたい画像を書いてください")
              : isSpeech
                ? t("読み上げる文章を書いてください")
              : mediaType === "audio"
                ? t("作りたい音楽を書いてください")
                : mediaType === "3d"
                  ? t("作りたい立体を書いてください（例：金色のドーナツ、青い結晶）")
                  : t("作りたい動画（絵コンテ）の場面を書いてください")
          }
          value={formValues.prompt}
          onChange={(event) => setFieldValue("prompt", event.target.value)}
          disabled={disabled}
          aria-invalid={showPromptError || undefined}
          aria-describedby={showPromptError ? promptErrorId : undefined}
        />
      </label>
      {needsEnglishPrompt(mediaType, selectedModel, formValues.prompt) ? (
        <p className="model-availability-note" role="status">
          {t("このモデルは英語の指示で学習しています。日本語では、書いた内容が結果に出ないことがあります。英語で書くと伝わりやすくなります。")}
        </p>
      ) : null}
      {mediaType === "image" && controlMode === "quick" ? null : renderPromptError()}

      {(controlMode === "advanced" || mediaType === "video") &&
      (mediaType === "image" || mediaType === "video") ? (
        <>
          <label className="field-group field-group--full">
            <span>{t("避けたい要素")}</span>
            <textarea
              name="negativePrompt"
              rows={4}
              placeholder={t("例：ぼやけ、余分な人物、文字")}
              value={formValues.negativePrompt}
              onChange={(event) => setFieldValue("negativePrompt", event.target.value)}
              disabled={disabled}
              aria-describedby={negativePromptUnsupported ? "negative-prompt-unsupported" : undefined}
            />
          </label>
          {renderNegativePromptNote()}
        </>
      ) : null}
    </section>
  );

  const renderSoundEffectSection = () => (
    <section className="form-section">
      <div className="form-section__header">
        <div>
          <h3>{t("効果音の種類")}</h3>
          <p>{t("種類を選んで作ります。シードが空なら、作るたびに少し違う音になります")}</p>
        </div>
      </div>
      <div className="preset-row" role="group" aria-label={t("効果音の種類")}>
        {soundEffectOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`secondary-button ${formValues.soundEffect === option.value ? "is-selected" : ""}`}
            onClick={() => setFieldValue("soundEffect", option.value)}
            aria-pressed={formValues.soundEffect === option.value}
            disabled={disabled}
          >
            {t(option.label)}
          </button>
        ))}
      </div>
      <div className="field-grid field-grid--balanced">
        <label className="field-group">
          <span>{t("名前（任意）")}</span>
          <input
            type="text"
            name="prompt"
            value={formValues.prompt}
            onChange={(event) => setFieldValue("prompt", event.target.value)}
            placeholder={t("例：宝箱を開けた音")}
            aria-describedby="sound-effect-name-help"
            disabled={disabled}
          />
          <small id="sound-effect-name-help" className="field-help">
            {t("ライブラリで見つけるための名前です。音には影響しません。")}
          </small>
        </label>
        <label className="field-group">
          <span>{t("シード")}</span>
          <input
            type="number"
            inputMode="numeric"
            step="1"
            name="seed"
            placeholder={t("ランダム")}
            value={formValues.seed}
            onChange={(event) => setFieldValue("seed", event.target.value)}
            aria-describedby="sound-effect-seed-help"
            disabled={disabled}
          />
          <small id="sound-effect-seed-help" className="field-help">
            {t("同じ種類と同じシードなら、同じ音になります。")}
          </small>
        </label>
      </div>
    </section>
  );

  const renderAudioTaskSwitch = () => (
    <div className="view-toolbar audio-task-switch">
      <span className="view-toolbar__label" id="audio-task-label">
        {t("作るもの")}
      </span>
      <div className="mode-toggle media-switch" role="group" aria-labelledby="audio-task-label">
        {audioTasks.map(({ value, label }) => {
          const isMissing = !allModelOptions.some(
            (option) => option.isAvailable && audioTaskOf(option) === value,
          );
          return (
            <button
              key={value}
              type="button"
              className={`mode-toggle__button ${audioTask === value ? "is-active" : ""}`}
              onClick={() => changeAudioTask(value)}
              aria-pressed={audioTask === value}
              disabled={disabled}
            >
              {t(label)}
              {isMissing ? <span className="media-switch__note">{t("準備が必要")}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );

  const renderVoiceSection = () => (
    <section className="form-section">
      <div className="form-section__header">
        <div>
          <h3>{t("声の設定")}</h3>
          <p>
            {voices.length > 0 || engineVoiceList.length > 0
              ? t("声と、読む速さを選びます")
              : t("読む速さを選びます。声は読み上げソフトの標準の声です")}
          </p>
        </div>
      </div>
      <div className="field-grid voice-settings">
        {voices.length > 0 ? (
          <label className="field-group">
            <span>{t("声の種類")}</span>
            <select
              name="voice"
              value={voice}
              onChange={(event) => setFieldValue("voice", event.target.value)}
              disabled={disabled}
            >
              {voices.map((option) => (
                <option key={option} value={option}>
                  {voiceLabel(option, t)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {engineVoiceList.length > 0 ? (
          <label className="field-group">
            <span>{t("声の種類")}</span>
            <select
              name="voice"
              value={voice}
              onChange={(event) => setFieldValue("voice", event.target.value)}
              aria-describedby="engine-voice-help"
              disabled={disabled}
            >
              {groupByCharacter(engineVoiceList).map(([name, styles]) => (
                <optgroup key={name} label={name}>
                  {styles.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.style ? `${option.name}（${option.style}）` : option.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <small id="engine-voice-help" className="field-help">
              {t("利用条件はキャラクターごとに違います。公開する前に VOICEVOX の規約を確認してください。")}
            </small>
          </label>
        ) : null}
        <label className="field-group">
          <span>{t("読む速さ")}</span>
          <input
            type="number"
            inputMode="decimal"
            min="0.5"
            max="2"
            step="0.1"
            name="speechSpeed"
            value={formValues.speechSpeed}
            onChange={(event) => setFieldValue("speechSpeed", event.target.value)}
            onBlur={() =>
              setFieldValue("speechSpeed", String(parseSpeechSpeed(formValues.speechSpeed)))
            }
            aria-describedby="speech-speed-help"
            disabled={disabled}
          />
          <small id="speech-speed-help" className="field-help">
            {t("1 がふつうです。0.5（ゆっくり）から 2（速い）まで選べます。")}
          </small>
        </label>
      </div>
      {engineVoices.failed ? (
        <div className="model-availability-note" role="status">
          <p>{t("声の一覧を読み込めませんでした。このまま生成すると、標準の声になります。")}</p>
          <button type="button" className="secondary-button" onClick={engineVoices.retry}>
            {t("声の一覧を読み込み直す")}
          </button>
        </div>
      ) : null}
      {voiceNote ? (
        <p className="model-availability-note" role="status">
          {t(voiceNote)}
        </p>
      ) : null}
    </section>
  );

  const renderPromptOrganizer = () =>
    mediaType === "image" ? (
      <PromptOrganizer
        prompt={formValues.prompt}
        negativePrompt={formValues.negativePrompt}
        fallbackPrompt={
          formValues.imageBriefSubject.trim() ? buildSimpleImagePrompt(formValues) : ""
        }
        modelId={formValues.modelId}
        disabled={disabled}
        onApply={(prompt, negativePrompt) =>
          setFormValues((current) => ({ ...current, prompt, negativePrompt }))
        }
      />
    ) : null;

  const renderSimpleImageBrief = () => {
    if (mediaType !== "image" || controlMode !== "quick") {
      return null;
    }

    return (
      <section className="form-section simple-brief">
        <div className="form-section__header">
          <div>
            <h3>{t("何を作りたいですか？")}</h3>
            <p>{t("用途、主役、雰囲気を選ぶと、送信する内容を下に組み立てます。")}</p>
          </div>
        </div>
        <div className="preset-row" role="group" aria-label={t("制作目的")}>
          {["SNS投稿", "キャラクター", "商品イメージ", "YouTube サムネイル", "自由入力"].map((purpose) => (
            <button
              key={purpose}
              type="button"
              className={`secondary-button ${formValues.imageBriefPurpose === purpose ? "is-selected" : ""}`}
              onClick={() => setFieldValue("imageBriefPurpose", purpose)}
              aria-pressed={formValues.imageBriefPurpose === purpose}
              disabled={disabled}
            >
              {t(purpose)}
            </button>
          ))}
        </div>
        <div className="field-grid field-grid--balanced">
          <label className="field-group">
            <span>{t("1. 主役・内容")}</span>
            <input
              type="text"
              name="imageBriefSubject"
              aria-invalid={showPromptError || undefined}
              aria-describedby={showPromptError ? promptErrorId : undefined}
              value={formValues.imageBriefSubject}
              onChange={(event) => setFieldValue("imageBriefSubject", event.target.value)}
              placeholder={t("例：夕暮れのカフェで本を読む人物")}
              disabled={disabled}
            />
          </label>
          <label className="field-group">
            <span>{t("2. 雰囲気")}</span>
            <select
              value={formValues.imageBriefMood}
              onChange={(event) => setFieldValue("imageBriefMood", event.target.value)}
              disabled={disabled}
            >
              <option value="やわらかい光">{t("やわらかい光")}</option>
              <option value="明るくクリーン">{t("明るくクリーン")}</option>
              <option value="映画のような光">{t("映画のような光")}</option>
              <option value="落ち着いたトーン">{t("落ち着いたトーン")}</option>
            </select>
          </label>
        </div>
        {renderPromptError()}
        <label className="field-group field-group--full">
          <span>{t("避けたい要素")}</span>
          <input
            type="text"
            value={formValues.negativePrompt}
            onChange={(event) => setFieldValue("negativePrompt", event.target.value)}
            placeholder={t("例：文字、ぼやけ、余分な人物")}
            disabled={disabled}
            aria-describedby={negativePromptUnsupported ? "negative-prompt-unsupported" : undefined}
          />
        </label>
        {renderNegativePromptNote()}
        <div className="simple-brief__summary">
          <div>
            <span>{t("作られる内容の要約")}</span>
            <strong>{[
              formValues.imageBriefSubject || t("主役を入力"),
              formValues.imageBriefPurpose,
              formValues.imageBriefMood,
            ].join("、")}</strong>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={applySimpleBrief}
            disabled={disabled || !formValues.imageBriefSubject.trim()}
          >
            {t("プロンプトに反映")}
          </button>
        </div>
      </section>
    );
  };

  const renderQuickControls = () => {
    if (mediaType === "image") {
      return (
        <section className="form-section">
          <div className="form-section__header">
            <div>
              <h3>{t("基本の設定")}</h3>
              <p>{t("縦横比と画風だけ決めれば作れます")}</p>
            </div>
          </div>

          <div className="field-grid field-grid--balanced">
            <label className="field-group">
              <span>{t("縦横比")}</span>
              <select
                name="imageFormat"
                value={imageFormatValue}
                onChange={(event) => {
                  const nextPreset = imageFormatPresets.find(
                    (preset) => preset.value === event.target.value,
                  );
                  if (!nextPreset) {
                    return;
                  }
                  setFieldValue("width", String(nextPreset.width));
                  setFieldValue("height", String(nextPreset.height));
                }}
                disabled={disabled}
              >
                {imageFormatPresets.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {t(preset.label)}
                  </option>
                ))}
                <option value="custom">{t("カスタム")}</option>
              </select>
            </label>

            {loraOptions.length > 0 ? (
              <label className="field-group">
                <span>{t("画風（LoRA）")}</span>
                <select
                  name="loraPreset"
                  value={
                    loraOptions.some((option) => option.path === formValues.loraPath)
                      ? formValues.loraPath
                      : ""
                  }
                  onChange={(event) => setFieldValue("loraPath", event.target.value)}
                  disabled={disabled}
                >
                  <option value="">{t("ベースモデルのみ")}</option>
                  {loraOptions.map((option) => (
                    <option key={option.id} value={option.path}>
                      {option.displayName}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        </section>
      );
    }

    if (mediaType === "audio") {
      return (
        <section className="form-section">
          <div className="form-section__header">
            <div>
              <h3>{t("基本の設定")}</h3>
              <p>{t("長さ、テンポ、雰囲気、構成を決めます")}</p>
            </div>
          </div>

          <div className="field-grid field-grid--controls">
            <label className="field-group">
              <span>{t("長さ（秒）")}</span>
              <input
                type="number"
                inputMode="numeric"
                min={isLongFormAudio ? "31" : "2"}
                max={isLongFormAudio ? "120" : "30"}
                step="1"
                name="durationSeconds"
                value={formValues.durationSeconds}
                onChange={(event) => setFieldValue("durationSeconds", event.target.value)}
                disabled={disabled}
              />
            </label>
            {isLongFormAudio ? (
              <label className="field-group">
                <span>{t("延長の間隔（秒）")}</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min="5"
                  max="29"
                  step="1"
                  name="extendStrideSeconds"
                  aria-label={t("延長の間隔（秒）")}
                  aria-describedby="audio-extend-stride-help"
                  value={formValues.extendStrideSeconds}
                  onChange={(event) =>
                    setFieldValue("extendStrideSeconds", event.target.value)
                  }
                  disabled={disabled}
                />
                <small id="audio-extend-stride-help" className="field-help">
                  {t("生成区間を重ねる間隔です。小さいほど文脈を保ちますが処理時間が増えます。")}
                </small>
              </label>
            ) : null}
            <label className="field-group">
              <span>BPM</span>
              <input
                type="number"
                inputMode="numeric"
                min="40"
                max="240"
                step="1"
                name="bpm"
                value={formValues.bpm}
                onChange={(event) => setFieldValue("bpm", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>{t("雰囲気")}</span>
              <select
                name="mood"
                value={formValues.mood}
                onChange={(event) => setFieldValue("mood", event.target.value)}
                disabled={disabled}
              >
                {formValues.mood && !hasOption(audioMoodOptions, formValues.mood) ? (
                  <option value={formValues.mood}>{t("{value}（復元）", { value: formValues.mood })}</option>
                ) : null}
                {audioMoodOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-group">
              <span>{t("ジャンル")}</span>
              <select
                name="genre"
                value={formValues.genre}
                onChange={(event) => setFieldValue("genre", event.target.value)}
                disabled={disabled}
              >
                {formValues.genre && !hasOption(audioGenreOptions, formValues.genre) ? (
                  <option value={formValues.genre}>{t("{value}（復元）", { value: formValues.genre })}</option>
                ) : null}
                {audioGenreOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-group">
              <span>{t("構成")}</span>
              <select
                name="structure"
                value={formValues.structure}
                onChange={(event) => setFieldValue("structure", event.target.value)}
                disabled={disabled}
              >
                {formValues.structure &&
                !hasOption(audioStructureOptions, formValues.structure) ? (
                  <option value={formValues.structure}>
                    {t("{value}（復元）", { value: formValues.structure })}
                  </option>
                ) : null}
                {audioStructureOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="field-group field-group--full">
            <span>{t("楽器")}</span>
            <input
              type="text"
              name="instruments"
              aria-label={t("楽器")}
              aria-describedby="audio-instruments-help"
              placeholder={t("例：warm synth, soft percussion, electric bass")}
              value={formValues.instruments}
              onChange={(event) => setFieldValue("instruments", event.target.value)}
              disabled={disabled}
            />
            <small id="audio-instruments-help" className="field-help">
              {t("カンマ区切りの楽器指定を、ジャンル・構成・BPMと一緒にMusicGenへ渡します。")}
            </small>
          </label>
        </section>
      );
    }

    if (mediaType === "3d") {
      return (
        <section className="form-section">
          <div className="form-section__header">
            <div>
              <h3>{t("基本の設定")}</h3>
              <p>{t("形と細かさを決めます。形は「プロンプトから選ぶ」のままでも作れます")}</p>
            </div>
          </div>

          <div className="field-grid field-grid--controls">
            <label className="field-group">
              <span>{t("形")}</span>
              <select
                name="meshShape"
                value={formValues.meshShape}
                onChange={(event) => setFieldValue("meshShape", event.target.value)}
                disabled={disabled}
              >
                {meshShapeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-group">
              <span>{t("細かさ")}</span>
              <select
                name="meshDetail"
                value={formValues.meshDetail}
                onChange={(event) => setFieldValue("meshDetail", event.target.value)}
                disabled={disabled}
              >
                {meshDetailOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>
      );
    }

    return (
      <section className="form-section">
        <div className="form-section__header">
          <div>
            <h3>{t("基本の設定")}</h3>
            <p>{t("長さ、カメラの動き、絵コンテの見た目を決めます")}</p>
          </div>
        </div>

        <div className="field-grid field-grid--controls">
          <label className="field-group">
            <span>{t("長さ（秒）")}</span>
            <input
              type="number"
              inputMode="numeric"
              min="2"
              max="60"
              step="1"
              name="durationSeconds"
              value={formValues.durationSeconds}
              onChange={(event) => setFieldValue("durationSeconds", event.target.value)}
              disabled={disabled}
            />
          </label>
          <label className="field-group">
            <span>{t("カメラの動き")}</span>
            <select
              name="cameraMotion"
              value={formValues.cameraMotion}
              onChange={(event) => setFieldValue("cameraMotion", event.target.value)}
              disabled={disabled}
            >
              <option value="push-in">{t("寄る")}</option>
              <option value="orbit">{t("回り込む")}</option>
              <option value="tilt-up">{t("見上げる")}</option>
              <option value="lateral">{t("横に流す")}</option>
            </select>
          </label>
          <label className="field-group">
            <span>{t("絵コンテの見た目")}</span>
            <select
              name="visualStyle"
              value={formValues.visualStyle}
              onChange={(event) => setFieldValue("visualStyle", event.target.value)}
              disabled={disabled}
            >
              <option value="storyboard">{t("絵コンテ")}</option>
              <option value="editorial-board">{t("エディトリアル")}</option>
              <option value="animatic">{t("アニマティック")}</option>
              <option value="blocking-pass">{t("配置確認")}</option>
            </select>
          </label>
        </div>
      </section>
    );
  };

  const renderAdvancedControls = () => {
    if (mediaType === "image") {
      return (
        <section className="form-section">
          <div className="form-section__header">
            <div>
              <h3>{t("詳細設定")}</h3>
              <p>{t("サイズ、ステップ数、シード、LoRA の強さを調整します")}</p>
            </div>
          </div>

          <div className="field-grid field-grid--controls">
            <label className="field-group">
              <span>{t("幅")}</span>
              <input
                type="number"
                inputMode="numeric"
                min="64"
                step="64"
                name="width"
                value={formValues.width}
                onChange={(event) => setFieldValue("width", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>{t("高さ")}</span>
              <input
                type="number"
                inputMode="numeric"
                min="64"
                step="64"
                name="height"
                value={formValues.height}
                onChange={(event) => setFieldValue("height", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>{t("ステップ数")}</span>
              <input
                type="number"
                inputMode="numeric"
                min="1"
                step="1"
                name="steps"
                value={formValues.steps}
                onChange={(event) => setFieldValue("steps", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>{t("プロンプトへの忠実さ")}</span>
              <input
                type="number"
                inputMode="decimal"
                min="1"
                step="0.1"
                name="guidanceScale"
                value={formValues.guidanceScale}
                onChange={(event) => setFieldValue("guidanceScale", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>{t("シード")}</span>
              <input
                type="number"
                inputMode="numeric"
                step="1"
                name="seed"
                placeholder={t("ランダム")}
                value={formValues.seed}
                onChange={(event) => setFieldValue("seed", event.target.value)}
                disabled={disabled}
              />
            </label>
            <div className="field-group">
              <label htmlFor="variation-count">{t("作る枚数")}</label>
              <input
                id="variation-count"
                type="number"
                inputMode="numeric"
                min="1"
                max="4"
                step="1"
                name="variationCount"
                value={formValues.variationCount}
                onChange={(event) =>
                  setFieldValue("variationCount", event.target.value)
                }
                aria-describedby="variation-count-hint"
                disabled={disabled}
              />
              <small id="variation-count-hint" className="field-hint">
                {t("1〜4 枚。シードを変えて再現できる形で作ります。")}
              </small>
            </div>
            <label className="field-group">
              <span>{t("LoRA の強さ")}</span>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.05"
                name="loraScale"
                value={formValues.loraScale}
                onChange={(event) => setFieldValue("loraScale", event.target.value)}
                disabled={disabled}
              />
            </label>
          </div>

          <label className="field-group field-group--full">
            <span>{t("LoRA のパス")}</span>
            <input
              type="text"
              name="loraPath"
              placeholder="./models/loras/mai.safetensors"
              value={formValues.loraPath}
              onChange={(event) => setFieldValue("loraPath", event.target.value)}
              disabled={disabled}
            />
          </label>
        </section>
      );
    }

    if (mediaType === "audio") {
      return (
        <section className="form-section">
          <div className="form-section__header">
            <div>
              <h3>{t("詳細設定")}</h3>
              <p>{t("プロンプトへの忠実さと、ばらつきを調整します")}</p>
            </div>
          </div>

          <div className="field-grid field-grid--balanced">
            <label className="field-group">
              <span>{t("プロンプトへの忠実さ")}</span>
              <input
                type="number"
                inputMode="decimal"
                min="1"
                max="10"
                step="0.1"
                name="guidanceScale"
                value={formValues.guidanceScale}
                onChange={(event) => setFieldValue("guidanceScale", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>{t("ばらつき（Temperature）")}</span>
              <input
                type="number"
                inputMode="decimal"
                min="0.1"
                max="2"
                step="0.1"
                name="temperature"
                value={formValues.temperature}
                onChange={(event) => setFieldValue("temperature", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>Top K</span>
              <input
                type="number"
                inputMode="numeric"
                min="0"
                max="1000"
                step="1"
                name="topK"
                value={formValues.topK}
                onChange={(event) => setFieldValue("topK", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>Top P</span>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                max="1"
                step="0.05"
                name="topP"
                value={formValues.topP}
                onChange={(event) => setFieldValue("topP", event.target.value)}
                disabled={disabled}
              />
            </label>
            <label className="field-group">
              <span>{t("シード")}</span>
              <input
                type="number"
                inputMode="numeric"
                step="1"
                name="seed"
                placeholder={t("ランダム")}
                value={formValues.seed}
                onChange={(event) => setFieldValue("seed", event.target.value)}
                disabled={disabled}
              />
            </label>
          </div>
        </section>
      );
    }

    if (mediaType === "3d") {
      return (
        <section className="form-section">
          <div className="form-section__header">
            <div>
              <h3>{t("詳細設定")}</h3>
              <p>{t("形と細かさに加えて、シードで同じ結果を作り直せるようにします")}</p>
            </div>
          </div>

          <div className="field-grid field-grid--controls">
            <label className="field-group">
              <span>{t("形")}</span>
              <select
                name="meshShape"
                value={formValues.meshShape}
                onChange={(event) => setFieldValue("meshShape", event.target.value)}
                disabled={disabled}
              >
                {meshShapeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-group">
              <span>{t("細かさ")}</span>
              <select
                name="meshDetail"
                value={formValues.meshDetail}
                onChange={(event) => setFieldValue("meshDetail", event.target.value)}
                disabled={disabled}
              >
                {meshDetailOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-group">
              <span>{t("シード")}</span>
              <input
                type="number"
                inputMode="numeric"
                step="1"
                name="seed"
                placeholder={t("ランダム")}
                value={formValues.seed}
                onChange={(event) => setFieldValue("seed", event.target.value)}
                disabled={disabled}
              />
            </label>
          </div>
        </section>
      );
    }

    return (
      <section className="form-section">
        <div className="form-section__header">
          <div>
            <h3>{t("詳細設定")}</h3>
            <p>{t("サイズとシードを指定して、同じ結果を作り直せるようにします")}</p>
          </div>
        </div>

        <div className="field-grid field-grid--controls">
          <label className="field-group">
            <span>{t("幅")}</span>
            <input
              type="number"
              inputMode="numeric"
              min="256"
              step="64"
              name="width"
              value={formValues.width}
              onChange={(event) => setFieldValue("width", event.target.value)}
              disabled={disabled}
            />
          </label>
          <label className="field-group">
            <span>{t("高さ")}</span>
            <input
              type="number"
              inputMode="numeric"
              min="256"
              step="64"
              name="height"
              value={formValues.height}
              onChange={(event) => setFieldValue("height", event.target.value)}
              disabled={disabled}
            />
          </label>
          <label className="field-group">
            <span>{t("シード")}</span>
            <input
              type="number"
              inputMode="numeric"
              step="1"
              name="seed"
              placeholder={t("ランダム")}
              value={formValues.seed}
              onChange={(event) => setFieldValue("seed", event.target.value)}
              disabled={disabled}
            />
          </label>
        </div>
      </section>
    );
  };

  return (
    <form
      id={formId}
      ref={formRef}
      className="prompt-form"
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
    >
      {showsAudioSwitch ? renderAudioTaskSwitch() : null}
      {audioTaskMissing ? (
        <section className="form-section" aria-label={t("モデルの準備")}>
          <p>
            {isSpeech
              ? t("声を作るには、読み上げのモデルが 1 つ必要です。下のどれかを用意してください。")
              : isSoundEffect
                ? t("効果音のモデルが見つかりません。")
                : t("音楽を作るには、音楽のモデルが 1 つ必要です。下のどれかを用意してください。")}
          </p>
          {renderMissingModels?.(modelOptions)}
        </section>
      ) : (
      <>
      <div className="form-toolbar">
        <div>
          <p className="eyebrow">
            {mediaType === "image"
              ? t("画像の下書き")
              : isSpeech
                ? t("ナレーションの下書き")
              : isSoundEffect
                ? t("効果音の下書き")
              : mediaType === "audio"
                ? t("音楽の下書き")
                : mediaType === "3d"
                  ? t("3D の下書き")
                  : t("動画の下書き")}
          </p>
          <p className="toolbar-copy">
            {mediaType === "image"
              ? t("短い言葉で主役を決め、モデルと LoRA で画風を寄せます。")
              : isSpeech
                ? selectedModel?.tags.includes("endpoint")
                  ? t("書いた文章を {model} が読み上げます。読み上げソフトを先に起動しておいてください。", {
                      model: selectedModel.displayName,
                    })
                  : t("書いた文章を {model} がこのパソコンの中で読み上げます。", {
                      model: selectedModel?.displayName ?? "",
                    })
              : isSoundEffect
                ? t("レトロゲーム風の短い音を、このパソコンの計算だけで作ります。")
              : mediaType === "audio"
                ? t("雰囲気、テンポ、長さを先に決めて、すぐに再生できるローカルループを作ります。")
                : mediaType === "3d"
                  ? t("プロンプトから GLB の立体を作り、プレビュー画像で形と色を確かめます。")
                  : t("プロンプトを絵コンテ動画にして、構図とカメラの動きをすばやく確かめます。")}
          </p>
        </div>

        {isSpeech || isSoundEffect ? null : <div className="toolbar-actions">
          <div className="preset-row" role="group" aria-label={t("プリセット")}>
            {mediaType === "image"
              ? productionImagePresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="secondary-button"
                    onClick={() => applyProductionImagePreset(preset)}
                    disabled={disabled}
                    aria-pressed={activeImagePreset?.preset.id === preset.id}
                    title={preset.intent}
                  >
                    {t(preset.name)}
                  </button>
                ))
              : null}
            {mediaType === "image"
              ? imagePresets.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    className="secondary-button"
                    onClick={() => applyImagePreset(preset)}
                    disabled={disabled}
                  >
                    {t(preset.name)}
                  </button>
                ))
              : mediaType === "audio"
                ? audioPresets.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      className="secondary-button"
                      onClick={() => applyAudioPreset(preset)}
                      disabled={disabled}
                    >
                      {t(preset.name)}
                    </button>
                  ))
                : mediaType === "3d"
                  ? null
                  : videoPresets.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      className="secondary-button"
                      onClick={() => applyVideoPreset(preset)}
                      disabled={disabled}
                    >
                      {t(preset.name)}
                    </button>
                  ))}
          </div>

          <div className="mode-toggle" role="tablist" aria-label={t("設定の細かさ")}>
            <button
              type="button"
              role="tab"
              aria-selected={controlMode === "quick"}
              className={`mode-toggle__button ${
                controlMode === "quick" ? "is-active" : ""
              }`}
              onClick={() => setControlMode("quick")}
              disabled={disabled}
            >
              {t("かんたん")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={controlMode === "advanced"}
              className={`mode-toggle__button ${
                controlMode === "advanced" ? "is-active" : ""
              }`}
              onClick={() => setControlMode("advanced")}
              disabled={disabled}
            >
              {t("詳細")}
            </button>
          </div>
        </div>}
      </div>

      {mediaType === "image" && activeImagePreset ? (
        <p className="form-status preset-summary" role="status" aria-live="polite">
          {t(
            "プリセット「{name}」の設定: {model} / {width}×{height} / {steps} ステップ / CFG {guidance}。値は下の欄でそのまま変更できます。",
            {
              name: t(activeImagePreset.preset.name),
              model: formValues.modelId || "-",
              width: formValues.width,
              height: formValues.height,
              steps: formValues.steps,
              guidance: formValues.guidanceScale,
            },
          )}
          {activeImagePreset.modelFallback
            ? ` ${t("推奨モデル {model} が未配置のため、選択中のモデルのまま適用しました。", {
                model: activeImagePreset.preset.modelId,
              })}`
            : null}
        </p>
      ) : null}

      <div className="form-grid">
        {renderSimpleImageBrief()}
        {isSoundEffect ? renderSoundEffectSection() : renderPromptSection()}
        {renderPromptOrganizer()}
        {isSpeech
          ? renderVoiceSection()
          : isSoundEffect
          ? null
          : controlMode === "quick"
            ? renderQuickControls()
            : renderAdvancedControls()}
        <section className="form-section">
          <div className="form-section__header">
            <div>
              <h3>
                {mediaType === "image"
                  ? t("モデルを選ぶ")
                  : mediaType === "audio"
                    ? t("モデルを選ぶ")
                    : t("モデルを選ぶ")}
              </h3>
              <p>
                {mediaType === "image"
                  ? t("使える画像モデルから選びます")
                  : mediaType === "audio"
                    ? t("使える音声モデルから選びます")
                    : mediaType === "3d"
                      ? t("使える 3D モデルから選びます")
                      : t("使える動画モデルから選びます")}
              </p>
            </div>
            {modelOptions.length > 0 ? (
              <div className="form-inline-stats" aria-label={t("モデルの配置状況")}>
                <span className="form-inline-stats__item">
                  {t("配置済み {count}/{total}", { count: availableModelCount, total: modelOptions.length })}
                </span>
                {unavailableModelCount > 0 ? (
                  <span className="form-inline-stats__item">
                    {t("未配置 {count}", { count: unavailableModelCount })}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="field-grid field-grid--balanced">
            {modelOptions.length > 0 ? (
              <label className="field-group field-group--full">
                <span>{t("モデル")}</span>
                <select
                  name="modelId"
                  value={formValues.modelId}
                  onChange={(event) => handleModelChange(event.target.value)}
                  disabled={disabled || availableModelCount === 0}
                >
                  {availableModelCount === 0 ? (
                    <option value="">{t("使えるモデルがありません")}</option>
                  ) : null}
                  {modelOptions.map((option) => (
                    <option
                      key={option.id}
                      value={option.id}
                      disabled={!option.isAvailable}
                    >
                      {option.displayName}
                      {isPlaceholderModel(option) ? t("（AI なし）") : ""}
                      {option.isAvailable ? "" : " (not installed)"}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {controlMode === "advanced" && mediaType === "image" && loraOptions.length > 0 ? (
              <label className="field-group field-group--full">
                <span>{t("LoRA 一覧")}</span>
                <select
                  name="loraPreset"
                  value={
                    loraOptions.some((option) => option.path === formValues.loraPath)
                      ? formValues.loraPath
                      : ""
                  }
                  onChange={(event) => setFieldValue("loraPath", event.target.value)}
                  disabled={disabled}
                >
                  <option value="">{t("使わない")}</option>
                  {loraOptions.map((option) => (
                    <option key={option.id} value={option.path}>
                      {option.displayName} ({option.relativePath})
                    </option>
                  ))}
                </select>
                <small className="field-help">
                  {t("ローカル配置済み LoRA を選択できます。必要なら下で手入力も可能です。")}
                </small>
              </label>
            ) : null}
          </div>

          {isPlaceholderModel(selectedModel) ? (
            <p className="model-availability-note">{t(placeholderNote(mediaType))}</p>
          ) : null}
          {unavailableModels.length > 0 ? (
            <p className="model-availability-note" role="status" aria-live="polite">
              {t("未配置: {names}。配置先と必要なファイルは「準備」画面で確認できます。", {
                names: unavailableModels.map((option) => option.displayName).join(t("、")),
              })}
            </p>
          ) : null}
        </section>
      </div>

      <div className="form-actions form-actions--footer">
        <button 
          type="submit" 
          disabled={disabled || !canSubmit}
        >
          {submitLabel ?? t("生成する")}
        </button>
        {resultLink ? (
          <button type="button" className="secondary-button" onClick={resultLink.onClick}>
            {resultLink.label}
          </button>
        ) : null}
        {statusMessage ? (
          <p className="form-actions__status" role="status" aria-live="polite">
            {statusMessage}
          </p>
        ) : (
          <p className="form-actions__status form-actions__hint">
            {t("⌘ / Ctrl + Enter でも生成できます")}
          </p>
        )}
      </div>
      </>
      )}
    </form>
  );
}
