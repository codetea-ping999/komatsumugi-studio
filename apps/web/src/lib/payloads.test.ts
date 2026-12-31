import { describe, expect, it } from "vitest";

import type { PromptFormSubmitValues } from "../components/promptFormTypes";
import { buildGeneratePayload, buildReusePayload } from "./payloads";
import { buildQuickReviewPrompt, getQuickReviewIssueOptions } from "./quickReview";

const baseValues: PromptFormSubmitValues = {
  mediaType: "image",
  modelId: "sdxl",
  outputFormat: "png",
  prompt: "studio portrait",
  negativePrompt: "blurry",
  imageBriefPurpose: "SNS投稿",
  imageBriefSubject: "studio portrait",
  imageBriefMood: "やわらかい光",
  width: 1024,
  height: 1024,
  steps: 30,
  guidanceScale: 7.5,
  loraPath: "",
  loraScale: 0.8,
  seed: 42,
  variationCount: 3,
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
};

describe("generation payloads", () => {
  it("sends only the 3D shape and detail params with glb output", () => {
    const payload = buildGeneratePayload(
      { ...baseValues, mediaType: "3d", modelId: "procedural-mesh", meshShape: "torus", meshDetail: "low" },
      null,
    );
    expect(payload).toEqual({
      prompt: "studio portrait",
      model_id: "procedural-mesh",
      seed: 42,
      project_id: null,
      output_format: "glb",
      params: { shape: "torus", detail: "low" },
    });
  });

  it("sends only the selected GNM pose with no seed or procedural params", () => {
    const payload = buildGeneratePayload(
      { ...baseValues, mediaType: "3d", modelId: "gnm-body-preview", meshShape: "wave" },
      null,
    );
    expect(payload).toEqual({
      prompt: "studio portrait", model_id: "gnm-body-preview",
      seed: null, project_id: null, output_format: "glb", params: { pose: "wave" },
    });
  });

  it("includes optional LoRA fields only when a LoRA is selected", () => {
    const withoutLora = buildGeneratePayload(baseValues, "project-1");
    expect(withoutLora).toMatchObject({
      model_id: "sdxl",
      project_id: "project-1",
      output_format: "png",
      params: {
        width: 1024,
        height: 1024,
        steps: 30,
        variation_count: 3,
      },
    });
    expect(withoutLora.params).not.toHaveProperty("lora_path");

    const withLora = buildGeneratePayload(
      { ...baseValues, loraPath: "models/loras/style.safetensors" },
      null,
    );
    expect(withLora.params).toMatchObject({
      lora_path: "models/loras/style.safetensors",
      lora_scale: 0.8,
    });
  });

  it("normalizes audio-specific parameters", () => {
    const payload = buildGeneratePayload(
      {
        ...baseValues,
        mediaType: "audio",
        modelId: "musicgen-small",
        outputFormat: "wav",
        durationSeconds: 12,
        guidanceScale: 3,
        bpm: 110,
        mood: "energetic",
      },
      null,
    );

    expect(payload).toEqual({
      prompt: "studio portrait",
      model_id: "musicgen-small",
      seed: 42,
      project_id: null,
      output_format: "wav",
      params: {
        duration_seconds: 12,
        guidance_scale: 3,
        bpm: 110,
        mood: "energetic",
        genre: "electronic",
        instruments: "warm analog synth, soft percussion",
        structure: "seamless loop",
        temperature: 1,
        top_k: 250,
        top_p: 0,
      },
    });
  });

  it("sends lyrics only when there are any", () => {
    const audio = { ...baseValues, mediaType: "audio" as const, modelId: "acestep-v15-turbo" };

    expect(buildGeneratePayload(audio, null).params).not.toHaveProperty("lyrics");
    expect(
      buildGeneratePayload({ ...audio, lyrics: "[Verse]\n灯台まで走れ" }, null).params,
    ).toMatchObject({ lyrics: "[Verse]\n灯台まで走れ" });
  });

  it("sends only the length for a sound effect", () => {
    const payload = buildGeneratePayload(
      { ...baseValues, mediaType: "audio", soundEffect: true, durationSeconds: 3 },
      null,
    );
    expect(payload.params).toEqual({ duration_seconds: 3, sound_effect: true });
  });

  it("adds AudioCraft extend stride only for a long-form draft", () => {
    const payload = buildGeneratePayload(
      {
        ...baseValues,
        mediaType: "audio",
        modelId: "musicgen-long-form",
        durationSeconds: 45,
        extendStrideSeconds: 10,
      },
      null,
    );

    expect(payload.params).toMatchObject({
      duration_seconds: 45,
      extend_stride_seconds: 10,
    });
  });

  it("adds reuse intent without changing the media payload", () => {
    expect(buildReusePayload(baseValues, "project-1")).toMatchObject({
      action: "variation",
      prompt: "studio portrait",
      project_id: "project-1",
      output_format: "png",
    });
  });

  it("clears the source's lyrics and sound-effect mode when they are switched off", () => {
    const audio = { ...baseValues, mediaType: "audio" as const };
    expect(buildReusePayload(audio, null).params).toMatchObject({
      lyrics: "",
      sound_effect: false,
    });
    expect(buildReusePayload({ ...audio, lyrics: "la la" }, null).params).toMatchObject({
      lyrics: "la la",
      sound_effect: false,
    });
    expect(buildReusePayload({ ...audio, soundEffect: true }, null).params).toMatchObject({
      lyrics: "",
      sound_effect: true,
    });
    expect(buildReusePayload(audio, null, { speech: true }).params).toEqual({});
    expect(buildReusePayload(baseValues, null).params).not.toHaveProperty("lyrics");
  });

  it("keeps a quick-review action and tags with the reused request", () => {
    expect(
      buildReusePayload(baseValues, "project-1", {
        action: "rerun",
        params: {
          review_issue_tags: ["mood"],
          review_source: "quick-review",
        },
      }),
    ).toMatchObject({
      action: "rerun",
      params: {
        review_issue_tags: ["mood"],
        review_source: "quick-review",
      },
    });
  });

  it("keeps the melody action and selected conditioning model", () => {
    expect(
      buildReusePayload(
        { ...baseValues, mediaType: "audio", modelId: "musicgen-melody" },
        null,
        { action: "melody" },
      ),
    ).toMatchObject({
      action: "melody",
      model_id: "musicgen-melody",
    });
  });

  it("offers only media-appropriate quick-review reasons and clear prompt instructions", () => {
    expect(getQuickReviewIssueOptions("image").map((option) => option.id)).toEqual([
      "composition",
      "subject_shape",
      "mood",
      "color_lighting",
      "remove_text",
    ]);
    expect(getQuickReviewIssueOptions("audio").map((option) => option.id)).toEqual([
      "mood",
      "duration_tempo",
    ]);
    expect(
      buildQuickReviewPrompt("editorial product shot", ["remove_text", "color_lighting"]),
    ).toBe(
      "editorial product shot Keep the main subject and intent. Improve the color and lighting. Remove all visible text.",
    );
  });

  it("uses the learned model MP4 contract for video generation", () => {
    const payload = buildGeneratePayload(
      {
        ...baseValues,
        mediaType: "video",
        modelId: "learned-video",
        outputFormat: "mp4",
        width: 720,
        height: 480,
      },
      null,
    );

    expect(payload).toMatchObject({
      model_id: "learned-video",
      output_format: "mp4",
      params: { width: 720, height: 480, num_frames: 49, fps: 8 },
    });
  });
});
