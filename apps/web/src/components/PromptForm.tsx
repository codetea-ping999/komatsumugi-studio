import { isPlaceholderModel, placeholderNote } from "../lib/placeholderModels";
import { needsEnglishPrompt } from "../lib/promptLanguage";
import { preferredAutomaticModel } from "../lib/modelCards";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  audioDurationRange,
  audioGenreOptions,
  audioMoodOptions,
  audioPresets,
  audioStructureOptions,
  soundEffectPresets,
  defaultPromptFormValues,
  imageFormatPresets,
  imagePresets,
  meshDetailOptions,
  meshShapeOptions,
  videoPresets,
} from "./promptFormConfig";
import type {
  LoraOption,
  SoundEffectPreset,
  AudioPreset,
  ControlMode,
  ImagePreset,
  MediaType,
  PromptFormProps,
  PromptFormState,
  PromptFormSubmitValues,
  VideoPreset,
} from "./promptFormTypes";
import { CharacterComposer } from "./CharacterComposer";
import { forgetReplaced } from "../lib/characters";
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
    lyrics: merged.lyrics,
    soundEffect: merged.soundEffect,
    structure: merged.structure,
    temperature: String(merged.temperature),
    topK: String(merged.topK),
    topP: String(merged.topP),
    cameraMotion: merged.cameraMotion,
    visualStyle: merged.visualStyle,
    meshShape: merged.meshShape,
    meshDetail: merged.meshDetail,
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
    lyrics: formValues.lyrics,
    soundEffect: formValues.soundEffect,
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
  modelOptions = [],
  loraOptions = [],
  initialValues,
  submitLabel,
  disabled = false,
  canSubmit = true,
  statusMessage = null,
  onSubmit,
  onDraftChange,
  resultLink,
}: PromptFormProps) {
  const t = useT();
  const formRef = useRef<HTMLFormElement>(null);
  const [promptMissing, setPromptMissing] = useState(false);
  const [formValues, setFormValues] = useState<PromptFormState>(() =>
    createInitialState(initialValues),
  );
  const [controlMode, setControlMode] = useState<ControlMode>("quick");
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
  const missingModelSelection = modelOptions.length > 0 && !selectedModel?.isAvailable;
  const isGnmBody = mediaType === "3d" && formValues.modelId === "gnm-body-preview";
  const isLongFormAudio =
    mediaType === "audio" && Boolean(selectedModel?.tags.includes("long-form"));
  const isSongModel =
    mediaType === "audio" && Boolean(selectedModel?.tags.includes("song"));
  const [minimumDuration, maximumDuration] = audioDurationRange(selectedModel?.tags ?? []);
  const isSpeech = mediaType === "audio" && selectedModel?.taskType === "text-to-speech";
  const canMakeSoundEffects =
    mediaType === "audio" && Boolean(selectedModel?.tags.includes("sound-effects"));
  const isSoundEffect = canMakeSoundEffects && formValues.soundEffect;
  const loraFits = (option: LoraOption) =>
    !option.baseModel ||
    !selectedModel?.loraBaseModel ||
    option.baseModel === selectedModel.loraBaseModel;
  const mismatchedLora =
    mediaType === "image"
      ? loraOptions.find((option) => option.path === formValues.loraPath && !loraFits(option))
      : undefined;
  const loraErrorId = `${formId ?? "prompt-form"}-lora-error`;
  const renderLoraMismatch = () =>
    mismatchedLora ? (
      <small id={loraErrorId} className="field-error" role="alert">
        {t(
          "この LoRA は {base} 用のため、選んだモデルでは使えません。別の LoRA を選ぶか、LoRA を外してください。",
          { base: mismatchedLora.baseModel ?? "" },
        )}
      </small>
    ) : null;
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
    if (modelOptions.length === 0) {
      return;
    }
    const selectedModel = modelOptions.find((option) => option.id === formValues.modelId);
    if (selectedModel?.isAvailable) {
      if (mediaType === "audio") {
        const longForm = selectedModel.tags.includes("long-form");
        const duration = Number.parseInt(formValues.durationSeconds, 10);
        const [minimum, maximum] = audioDurationRange(selectedModel.tags);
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

    const preferredModel = preferredAutomaticModel(modelOptions);
    const nextModelId = preferredModel?.id ?? "";
    if (nextModelId === formValues.modelId) {
      return;
    }

    setFormValues((current) => ({
      ...current,
      modelId: nextModelId,
      meshShape: current.modelId === "gnm-body-preview"
        ? (typeof preferredModel?.defaultParams.shape === "string"
          ? preferredModel.defaultParams.shape : "auto")
        : current.meshShape,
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
  }, [formValues.modelId, mediaType, modelOptions]);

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
    forgetReplaced({ negativePrompt: preset.negativePrompt });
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
    forgetReplaced({ negativePrompt: preset.negativePrompt });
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
      durationSeconds: isLongFormAudio || maximumDuration > 30
        ? current.durationSeconds
        : String(preset.durationSeconds),
    }));
  };

  const applySoundEffectPreset = (preset: SoundEffectPreset) => {
    setFormValues((current) => ({
      ...current,
      prompt: preset.prompt,
      durationSeconds: String(preset.durationSeconds),
    }));
  };

  // Effects are seconds long and songs are not, so the length follows the choice.
  const handleSoundEffectChange = (soundEffect: boolean) => {
    setFormValues((current) => ({
      ...current,
      soundEffect,
      durationSeconds: String(
        soundEffect ? 5 : (selectedModel?.defaultParams.duration_seconds ?? 30),
      ),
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
    const selectedModel = modelOptions.find((option) => option.id === modelId);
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
        modelId === "gnm-body-preview"
          ? "neutral"
          : typeof selectedModel?.defaultParams.shape === "string"
            ? selectedModel.defaultParams.shape
            : current.modelId === "gnm-body-preview" ? "auto" : current.meshShape,
      meshDetail:
        typeof selectedModel?.defaultParams.detail === "string"
          ? selectedModel.defaultParams.detail
          : current.meshDetail,
    }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The keyboard shortcut reaches this even while the button is disabled.
    if (disabled || !canSubmit || missingModelSelection) {
      return;
    }

    const usesSimpleBrief = mediaType === "image" && controlMode === "quick";
    const simpleImagePrompt =
      usesSimpleBrief && formValues.imageBriefSubject.trim()
        ? buildSimpleImagePrompt(formValues)
        : "";
    if (!formValues.prompt.trim() && !simpleImagePrompt) {
      setPromptMissing(true);
      formRef.current
        ?.querySelector<HTMLElement>(
          usesSimpleBrief ? "[name=imageBriefSubject]" : "[name=prompt]",
        )
        ?.focus();
      return;
    }
    setPromptMissing(false);
    if (mismatchedLora) {
      formRef.current?.querySelector<HTMLElement>("[name=loraPreset]")?.focus();
      return;
    }

    onSubmit?.({
      mediaType,
      modelId: formValues.modelId,
      outputFormat: formValues.outputFormat,
      prompt: formValues.prompt.trim() || simpleImagePrompt,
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
      lyrics: isSongModel ? formValues.lyrics.trim() : "",
      soundEffect: isSoundEffect,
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
                ? isSoundEffect
                  ? t("何の音がどう鳴るかを書きます")
                  : t("細かな設定の前に、まず雰囲気を言葉で決めます")
                : mediaType === "3d"
                  ? isGnmBody
                    ? t("固定人物の試作名を入力します。人物の形は変わりません。")
                    : t("箱・球・円柱・円錐・ドーナツ型・結晶の基本形を、言葉から選んで作ります")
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
                ? isSoundEffect
                  ? t("例：heavy wooden door slamming shut, short echo")
                  : t("作りたい音楽を書いてください")
                : mediaType === "3d"
                  ? isGnmBody ? t("試作名（例：固定人物・手振り）") : t("作りたい立体を書いてください（例：金色のドーナツ、青い結晶）")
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
                  aria-label={t("画風（LoRA）")}
                  aria-invalid={mismatchedLora ? true : undefined}
                  aria-describedby={mismatchedLora ? loraErrorId : undefined}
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
                    <option
                      key={option.id}
                      value={option.path}
                      disabled={!loraFits(option)}
                    >
                      {option.displayName}
                      {loraFits(option) ? "" : t("（{base} 用）", { base: option.baseModel ?? "" })}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          {renderLoraMismatch()}
        </section>
      );
    }

    if (mediaType === "audio") {
      return (
        <section className="form-section">
          <div className="form-section__header">
            <div>
              <h3>{t("基本の設定")}</h3>
              <p>
                {isSoundEffect
                  ? t("効果音の長さを決めます")
                  : t("長さ、テンポ、雰囲気、構成を決めます")}
              </p>
            </div>
          </div>

          <div className="field-grid field-grid--controls">
            {canMakeSoundEffects ? (
              <label className="field-group">
                <span>{t("作るもの")}</span>
                <select
                  name="soundEffect"
                  value={isSoundEffect ? "effect" : "music"}
                  onChange={(event) => handleSoundEffectChange(event.target.value === "effect")}
                  disabled={disabled}
                >
                  <option value="music">{t("音楽")}</option>
                  <option value="effect">{t("効果音")}</option>
                </select>
              </label>
            ) : null}
            <label className="field-group">
              <span>{t("長さ（秒）")}</span>
              <input
                type="number"
                inputMode="numeric"
                min={minimumDuration}
                max={maximumDuration}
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
            {isSoundEffect ? null : (
              <>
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
              </>
            )}
          </div>

          {isSoundEffect ? null : (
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
                {t("カンマ区切りの楽器指定を、ジャンル・構成・BPMと一緒に音楽モデルへ渡します。")}
              </small>
            </label>
          )}

          {isSongModel ? (
            <label className="field-group field-group--full">
              <span>{t("歌詞（任意）")}</span>
              <textarea
                name="lyrics"
                rows={6}
                maxLength={3000}
                aria-label={t("歌詞（任意）")}
                aria-describedby="audio-lyrics-help"
                placeholder={t("例：[Verse]\n灯台まで走れ\n[Chorus]\n朝が来る前に")}
                value={formValues.lyrics}
                onChange={(event) => setFieldValue("lyrics", event.target.value)}
                disabled={disabled}
              />
              <small id="audio-lyrics-help" className="field-help">
                {t("空欄なら歌のない曲になります。[Verse] や [Chorus] の行で区切ると構成が伝わります。")}
              </small>
            </label>
          ) : null}
          {selectedModel?.tags.includes("ace-music") ? (
            <small className="field-help">
              {t("このモデルの提供元：")}
              <a href="https://acemusic.ai" target="_blank" rel="noreferrer">
                ACE Music
              </a>
            </small>
          ) : null}
          {selectedModel?.tags.includes("stability-ai") ? (
            <small className="field-help">
              {isSoundEffect
                ? t("指示文は英語で、何の音がどう鳴るかを書いてください。")
                : t("指示文は英語で書いてください。歌のない曲を作ります。")}{" "}
              <a href="https://stability.ai" target="_blank" rel="noreferrer">
                Powered by Stability AI
              </a>
            </small>
          ) : null}
        </section>
      );
    }

    if (mediaType === "3d") {
      if (isGnmBody) {
        return (
          <section className="form-section">
            <div className="form-section__header">
              <div>
                <h3>{t("GNM Body ポーズ試作")}</h3>
                <p>{t("固定された人物の静止3Dメッシュです。CPUで生成し、プロンプトやシードは体の形に反映しません。")}</p>
              </div>
            </div>
            <label className="field-group">
              <span>{t("ポーズ")}</span>
              <select
                name="meshShape"
                value={formValues.meshShape === "wave" ? "wave" : "neutral"}
                onChange={(event) => setFieldValue("meshShape", event.target.value)}
                disabled={disabled}
              >
                <option value="neutral">{t("ニュートラル")}</option>
                <option value="wave">{t("手を振る")}</option>
              </select>
            </label>
          </section>
        );
      }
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
            <small className="field-help">{t("2〜60 秒")}</small>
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
              placeholder="./models/loras/my-character.safetensors"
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
      if (isGnmBody) {
        return (
          <section className="form-section">
            <div className="form-section__header">
              <div>
                <h3>{t("GNM Body ポーズ試作")}</h3>
                <p>{t("固定された人物の静止3Dメッシュです。CPUで生成し、プロンプトやシードは体の形に反映しません。")}</p>
              </div>
            </div>
            <label className="field-group">
              <span>{t("ポーズ")}</span>
              <select
                name="meshShape"
                value={formValues.meshShape === "wave" ? "wave" : "neutral"}
                onChange={(event) => setFieldValue("meshShape", event.target.value)}
                disabled={disabled}
              >
                <option value="neutral">{t("ニュートラル")}</option>
                <option value="wave">{t("手を振る")}</option>
              </select>
            </label>
          </section>
        );
      }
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
      <div className="form-toolbar">
        <div>
          <p className="eyebrow">
            {mediaType === "image"
              ? t("画像の下書き")
              : isSpeech
                ? t("ナレーションの下書き")
              : mediaType === "audio"
                ? isSoundEffect ? t("効果音の下書き") : t("音楽の下書き")
                : mediaType === "3d"
                  ? t("3D の下書き")
                  : t("動画の下書き")}
          </p>
          <p className="toolbar-copy">
            {mediaType === "image"
              ? t("短い言葉で主役を決め、モデルと LoRA で画風を寄せます。")
              : isSpeech
                ? t("書いた文章を {model} が読み上げます。読み上げソフトを先に起動しておいてください。", {
                    model: selectedModel?.displayName ?? "",
                  })
              : mediaType === "audio"
                ? isSoundEffect
                  ? t("何の音かと長さを決めて、すぐに再生できる効果音を作ります。")
                  : t("雰囲気、テンポ、長さを先に決めて、すぐに再生できるローカルループを作ります。")
                : mediaType === "3d"
                  ? isGnmBody ? t("固定人物のポーズを選び、CPUで静止GLBを生成します。") : t("プロンプトから GLB の立体を作り、プレビュー画像で形と色を確かめます。")
                  : t("プロンプトを絵コンテ動画にして、構図とカメラの動きをすばやく確かめます。")}
          </p>
        </div>

        {isSpeech ? null : <div className="toolbar-actions">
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
                ? isSoundEffect
                  ? soundEffectPresets.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      className="secondary-button"
                      onClick={() => applySoundEffectPreset(preset)}
                      disabled={disabled}
                    >
                      {t(preset.name)}
                    </button>
                  ))
                  : audioPresets.map((preset) => (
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
        {mediaType === "image" && controlMode === "quick" ? (
          <CharacterComposer
            draft={formValues}
            loraOptions={loraOptions}
            loraFits={loraFits}
            disabled={disabled}
            onApply={(patch) => setFormValues((current) => ({ ...current, ...patch }))}
          />
        ) : null}
        {renderPromptSection()}
        {renderPromptOrganizer()}
        {isSpeech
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
                  ) : missingModelSelection ? (
                    <option value="" disabled>{t("モデルを選ぶ")}</option>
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
                  aria-label={t("LoRA 一覧")}
                  aria-invalid={mismatchedLora ? true : undefined}
                  aria-describedby={mismatchedLora ? loraErrorId : undefined}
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
                    <option
                      key={option.id}
                      value={option.path}
                      disabled={!loraFits(option)}
                    >
                      {option.displayName} ({option.relativePath})
                      {loraFits(option) ? "" : t("（{base} 用）", { base: option.baseModel ?? "" })}
                    </option>
                  ))}
                </select>
                {renderLoraMismatch()}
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
          disabled={disabled || !canSubmit || missingModelSelection}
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
    </form>
  );
}
