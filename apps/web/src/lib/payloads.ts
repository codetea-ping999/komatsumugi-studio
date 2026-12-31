import type { PromptFormSubmitValues } from "../components/promptFormTypes";

function buildGenerationPayload(
  values: PromptFormSubmitValues,
  projectId: string | null,
  speech = false,
): Record<string, unknown> {
  const common = {
    prompt: values.prompt,
    model_id: values.modelId,
    seed: values.seed,
    project_id: projectId,
  };

  if (values.mediaType === "image") {
    return {
      ...common,
      negative_prompt: values.negativePrompt || null,
      output_format: values.outputFormat || "png",
      params: {
        width: values.width,
        height: values.height,
        steps: values.steps,
        guidance_scale: values.guidanceScale,
        variation_count: values.variationCount,
        ...(values.loraPath
          ? { lora_path: values.loraPath, lora_scale: values.loraScale }
          : {}),
      },
    };
  }

  if (values.mediaType === "audio" && speech) {
    // Narration takes the text as is; the music controls mean nothing to it.
    return { ...common, output_format: "wav", params: {} };
  }

  if (values.mediaType === "audio" && values.soundEffect) {
    return {
      ...common,
      output_format: values.outputFormat || "wav",
      params: { duration_seconds: values.durationSeconds, sound_effect: true },
    };
  }

  if (values.mediaType === "audio") {
    return {
      ...common,
      output_format: values.outputFormat || "wav",
      params: {
        duration_seconds: values.durationSeconds,
        ...(values.extendStrideSeconds === null
          ? {}
          : { extend_stride_seconds: values.extendStrideSeconds }),
        guidance_scale: values.guidanceScale,
        bpm: values.bpm,
        mood: values.mood,
        genre: values.genre,
        instruments: values.instruments,
        ...(values.lyrics ? { lyrics: values.lyrics } : {}),
        structure: values.structure,
        temperature: values.temperature,
        top_k: values.topK,
        top_p: values.topP,
      },
    };
  }

  if (values.mediaType === "3d") {
    if (values.modelId === "gnm-body-preview") {
      return {
        ...common,
        seed: null,
        output_format: "glb",
        params: { pose: values.meshShape === "wave" ? "wave" : "neutral" },
      };
    }
    return {
      ...common,
      output_format: "glb",
      params: {
        shape: values.meshShape || "auto",
        detail: values.meshDetail || "medium",
      },
    };
  }

  return {
    ...common,
    negative_prompt: values.negativePrompt || null,
    output_format: values.outputFormat || "gif",
    params: {
      width: values.width,
      height: values.height,
      duration_seconds: values.durationSeconds,
      ...(values.outputFormat === "mp4" ? { num_frames: 49, fps: 8 } : {}),
      camera_motion: values.cameraMotion,
      visual_style: values.visualStyle,
    },
  };
}

export function buildGeneratePayload(
  values: PromptFormSubmitValues,
  projectId: string | null,
  options: { speech?: boolean } = {},
): Record<string, unknown> {
  return buildGenerationPayload(values, projectId, options.speech);
}

export function buildReusePayload(
  values: PromptFormSubmitValues,
  projectId: string | null,
  options: {
    action?: "variation" | "rerun" | "melody";
    params?: Record<string, unknown>;
    speech?: boolean;
  } = {},
): Record<string, unknown> {
  const generationPayload = buildGenerationPayload(values, projectId, options.speech);
  const generationParams = generationPayload.params;
  // The API merges these over the source's params, so a cleared control has to be
  // sent: leaving it out would keep the old lyrics or sound-effect mode.
  const clearedParams =
    values.mediaType === "audio" && !options.speech ? { lyrics: "", sound_effect: false } : {};
  return {
    action: options.action ?? "variation",
    ...generationPayload,
    params: {
      ...clearedParams,
      ...(generationParams && typeof generationParams === "object"
        ? (generationParams as Record<string, unknown>)
        : {}),
      ...options.params,
    },
  };
}
