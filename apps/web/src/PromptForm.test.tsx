import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PromptForm, type ModelOption } from "./components/PromptForm";
import { LocaleProvider } from "./i18n/LocaleProvider";
import { buildGeneratePayload, buildReusePayload } from "./lib/payloads";
import { createDraftFromRequestSnapshot, isVideoAsset } from "./studio";
import { createOutputUrl, formatApiErrorDetail } from "./studioClient";

const storyboardModel: ModelOption = {
  id: "storyboard-video",
  displayName: "Storyboard Video",
  defaultParams: {},
  tags: ["video"],
  isAvailable: true,
  isDefault: true,
  runtimeStatus: "ready",
  availabilityMessage: "Ready",
  installPath: "",
  supportsLocalInstall: false,
};

const sdxlModel: ModelOption = {
  id: "sdxl",
  displayName: "SDXL",
  defaultParams: { width: 1024, height: 1024, steps: 30, guidance_scale: 7.5 },
  tags: ["image"],
  isAvailable: true,
  isDefault: true,
  runtimeStatus: "ready",
  availabilityMessage: "Ready",
  installPath: "",
  supportsLocalInstall: false,
};

const animeModel: ModelOption = {
  ...sdxlModel,
  id: "anime-sdxl",
  displayName: "Anime SDXL",
  isDefault: false,
};

afterEach(() => {
  cleanup();
});

const openPick = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("tab", { name: "選んで作る" }));

describe("PromptForm", () => {
  it("points at the empty prompt instead of submitting it", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    render(
      <PromptForm mediaType="video" modelOptions={[storyboardModel]} onSubmit={handleSubmit} />,
    );

    await user.click(screen.getByRole("button", { name: "生成する" }));
    const prompt = screen.getByLabelText("プロンプト");
    expect(handleSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("プロンプトを入力してください。");
    expect(document.activeElement).toBe(prompt);
    expect(prompt.getAttribute("aria-invalid")).toBe("true");

    await user.type(prompt, "海");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not generate an image from the purpose and mood alone", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    render(<PromptForm mediaType="image" onSubmit={handleSubmit} />);

    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(handleSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "プロンプト" }));
    expect(screen.getByRole("alert").textContent).toBe("プロンプトを入力してください。");
  });

  it("keeps the subject question on the pick tab, and copies it into the prompt", async () => {
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" />);

    expect(screen.queryByLabelText("1. 主役・内容")).toBeNull();
    expect(screen.getAllByLabelText("避けたい要素")).toHaveLength(1);

    await openPick(user);
    await user.type(screen.getByLabelText("1. 主役・内容"), "夕暮れの花束");
    await user.click(screen.getByRole("button", { name: "プロンプトに反映" }));
    expect(
      (screen.getByRole("textbox", { name: "プロンプト" }) as HTMLTextAreaElement).value,
    ).toContain("夕暮れの花束");
  });

  it("explains an empty prompt in advanced mode even with a quick-mode subject", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    render(<PromptForm mediaType="image" onSubmit={handleSubmit} />);

    await openPick(user);
    await user.type(screen.getByLabelText("1. 主役・内容"), "夕暮れの花束");
    await user.click(screen.getByRole("tab", { name: "詳細" }));
    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(handleSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("プロンプトを入力してください。");
  });

  it("generates with Ctrl+Enter, but not while generation is blocked", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const props = {
      mediaType: "video" as const,
      modelOptions: [storyboardModel],
      onSubmit: handleSubmit,
    };
    const { rerender } = render(<PromptForm {...props} canSubmit={false} />);

    await user.type(screen.getByLabelText("プロンプト"), "海{Control>}{Enter}{/Control}");
    expect(handleSubmit).not.toHaveBeenCalled();

    rerender(<PromptForm {...props} />);
    await user.type(screen.getByLabelText("プロンプト"), "{Control>}{Enter}{/Control}");
    expect(handleSubmit).toHaveBeenCalledTimes(1);
    expect(handleSubmit.mock.calls[0][0].prompt).toBe("海");
  });

  it("offers no music controls for a narration model", async () => {
    render(
      <PromptForm
        mediaType="audio"
        modelOptions={[
          {
            ...storyboardModel,
            id: "voicevox",
            displayName: "VOICEVOX",
            taskType: "text-to-speech",
            defaultParams: {},
          },
        ]}
        initialValues={{ mediaType: "audio", modelId: "voicevox", prompt: "こんにちは" }}
      />,
    );
    expect(screen.getByLabelText("プロンプト")).toBeTruthy();
    expect(screen.queryByLabelText("BPM")).toBeNull();
    expect(screen.queryByRole("tab", { name: "詳細" })).toBeNull();
  });

  it("builds a 3D request from the shape and detail controls", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const meshModel: ModelOption = {
      ...storyboardModel,
      id: "procedural-mesh",
      displayName: "Procedural Mesh (no weights)",
      defaultParams: { shape: "auto", detail: "medium", output_format: "glb" },
      tags: ["3d"],
    };

    render(
      <PromptForm
        mediaType="3d"
        modelOptions={[meshModel]}
        initialValues={{ mediaType: "3d", modelId: "procedural-mesh", outputFormat: "glb" }}
        submitLabel="生成する"
        onSubmit={handleSubmit}
      />,
    );

    expect(screen.queryByLabelText("避けたい要素")).toBeNull();
    await user.type(screen.getByLabelText("プロンプト"), "青い結晶");
    await user.click(screen.getByRole("button", { name: "結晶" }));
    await user.selectOptions(screen.getByLabelText("細かさ"), "high");
    await user.click(screen.getByRole("button", { name: "生成する" }));

    const values = handleSubmit.mock.calls[0][0];
    expect(values).toMatchObject({
      mediaType: "3d",
      modelId: "procedural-mesh",
      prompt: "青い結晶",
      meshShape: "crystal",
      meshDetail: "high",
    });
    expect(buildGeneratePayload(values, null)).toMatchObject({
      output_format: "glb",
      params: { shape: "crystal", detail: "high" },
    });
  });

  it("makes a 3D shape from the picture alone", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PromptForm mediaType="3d" onSubmit={onSubmit} />);

    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "球" }));
    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "球", meshShape: "sphere" }),
    );
  });

  it("submits the simple image brief without requiring a separate prompt action", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();

    render(
      <PromptForm
        mediaType="image"
        modelOptions={[storyboardModel]}
        submitLabel="生成する"
        onSubmit={handleSubmit}
      />,
    );

    await openPick(user);
    await user.type(screen.getByLabelText("1. 主役・内容"), "夕暮れの花束");
    await user.click(screen.getByRole("button", { name: "生成する" }));

    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "夕暮れの花束, clear focal point, simple background, soft light",
        imageBriefSubject: "夕暮れの花束",
      }),
    );
  });

  it("tells the user a FLUX negative prompt is not applied, and leaves SDXL unchanged", async () => {
    const user = userEvent.setup();
    const sdxlModel: ModelOption = {
      ...storyboardModel,
      id: "sdxl",
      displayName: "SDXL",
      tags: ["image"],
    };
    const fluxModel: ModelOption = {
      ...sdxlModel,
      id: "flux-1-dev",
      displayName: "FLUX.1-dev",
      isDefault: false,
      supportsNegativePrompt: false,
    };

    render(<PromptForm mediaType="image" modelOptions={[sdxlModel, fluxModel]} />);

    expect(screen.queryByRole("note")).toBeNull();
    await user.selectOptions(screen.getByLabelText("モデル"), "flux-1-dev");
    const note = await screen.findByRole("note");
    expect(note.textContent).toContain("flux-1-dev");
    expect(screen.getByLabelText("避けたい要素").getAttribute("aria-describedby")).toBe(
      "negative-prompt-unsupported",
    );

    await user.selectOptions(screen.getByLabelText("モデル"), "sdxl");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("applies a production image preset to visible controls and submits user overrides", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();

    render(
      <PromptForm
        mediaType="image"
        modelOptions={[sdxlModel, animeModel]}
        submitLabel="生成する"
        onSubmit={handleSubmit}
      />,
    );

    await user.type(screen.getByLabelText("プロンプト"), "夕暮れの花束");
    await user.click(screen.getByRole("button", { name: "ポートレート" }));

    expect(screen.getByRole("button", { name: "ポートレート" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByText(/プリセット「ポートレート」の設定: sdxl \/ 832×1024 \/ 30 ステップ/)).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "詳細" }));
    const steps = screen.getByLabelText("ステップ数") as HTMLInputElement;
    expect(steps.value).toBe("30");
    await user.clear(steps);
    await user.type(steps, "12");
    expect(screen.getByText(/832×1024 \/ 12 ステップ \/ CFG 6.5/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "生成する" }));

    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: "sdxl",
        width: 832,
        height: 1024,
        steps: 12,
        guidanceScale: 6.5,
        prompt: expect.stringMatching(/^夕暮れの花束, portrait photograph/),
        negativePrompt: expect.stringContaining("deformed face"),
      }),
    );
  });

  it("switches to the preset model and keeps the current one when it is not installed", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const { unmount } = render(
      <PromptForm
        mediaType="image"
        modelOptions={[sdxlModel, animeModel]}
        submitLabel="生成する"
        onSubmit={handleSubmit}
      />,
    );

    await user.click(screen.getByRole("button", { name: "アニメ" }));
    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(handleSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ modelId: "anime-sdxl", width: 1024, steps: 28 }),
    );
    unmount();

    render(
      <PromptForm
        mediaType="image"
        modelOptions={[sdxlModel, { ...animeModel, isAvailable: false }]}
        submitLabel="生成する"
        onSubmit={handleSubmit}
      />,
    );
    await user.click(screen.getByRole("button", { name: "シネマティック" }));
    await user.click(screen.getByRole("button", { name: "アニメ" }));
    expect(screen.getByText(/推奨モデル anime-sdxl が未配置のため/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(handleSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        modelId: "sdxl",
        width: 1024,
        height: 1024,
        prompt: expect.not.stringContaining("cinematic film still"),
      }),
    );
  });

  it("keeps free-form purpose out of the generated prompt and preserves negatives", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();

    render(
      <PromptForm
        mediaType="image"
        modelOptions={[storyboardModel]}
        submitLabel="生成する"
        onSubmit={handleSubmit}
      />,
    );

    await openPick(user);
    await user.click(screen.getByRole("button", { name: "自由入力" }));
    await user.type(screen.getByLabelText("1. 主役・内容"), "霧の森の小屋");
    await user.type(screen.getByLabelText("避けたい要素"), "文字");
    await user.click(screen.getByRole("button", { name: "生成する" }));

    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "霧の森の小屋, soft light",
        negativePrompt: "文字",
      }),
    );
  });

  it("builds an editable simple image brief before generation", async () => {
    const user = userEvent.setup();

    render(<PromptForm mediaType="image" modelOptions={[storyboardModel]} />);

    await openPick(user);
    await user.type(screen.getByLabelText("1. 主役・内容"), "夕暮れの花束");
    await user.click(screen.getByRole("button", { name: "プロンプトに反映" }));

    expect((screen.getByLabelText("プロンプト") as HTMLTextAreaElement).value).toContain(
      "夕暮れの花束",
    );
    expect(screen.getByText("送信するプロンプト")).toBeTruthy();
  });

  it("starts the image form at the prompt, then the styles, on both simple tabs", async () => {
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" modelOptions={[storyboardModel]} />);
    const follows = (first: Element, second: Element) =>
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING;

    expect(
      follows(screen.getByLabelText("プロンプト"), screen.getByRole("group", { name: "作風" })),
    ).toBeTruthy();
    await openPick(user);
    expect(screen.getByLabelText("1. 主役・内容")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "詳細" }));
    expect(screen.queryByLabelText("1. 主役・内容")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "文で書く" }));
    expect(screen.queryByLabelText("1. 主役・内容")).toBeNull();
  });

  it("previews exactly the quick-image prompt sent, including unchanged and explicitly replaced drafts", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PromptForm mediaType="image" modelOptions={[storyboardModel]} onSubmit={onSubmit} />);
    await openPick(user);
    const subject = screen.getByLabelText("1. 主役・内容");
    const prompt = screen.getByLabelText("プロンプト");
    const preview = () => screen.getByText("送信するプロンプト").parentElement;
    const warning = /入力済みのプロンプトを送信します/;

    await user.type(subject, "Forest cabin");
    expect(preview()?.textContent).toContain("Forest cabin, clear focal point, simple background, soft light");
    expect(screen.queryByText(warning)).toBeNull();
    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({
      prompt: "Forest cabin, clear focal point, simple background, soft light",
    }));

    await user.type(prompt, "Existing beach scene");
    expect(preview()?.textContent).toContain("Existing beach scene");
    expect(screen.getByText(warning)).toBeTruthy();
    await user.clear(subject);
    await user.type(subject, "Mountain sunrise");
    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: "Existing beach scene" }));

    await user.click(screen.getByRole("button", { name: "プロンプトに反映" }));
    const applied = "Mountain sunrise, clear focal point, simple background, soft light";
    expect((prompt as HTMLTextAreaElement).value).toBe(applied);
    expect(preview()?.textContent).toContain(applied);
    expect(screen.queryByText(warning)).toBeNull();
    await user.click(screen.getByRole("button", { name: "生成する" }));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: applied }));
  });

  it.each([
    { locale: "ja" as const, pickLabel: "選んで作る", subjectLabel: "1. 主役・内容", applyLabel: "プロンプトに反映", submitLabel: "生成する", summaryLabel: "送信するプロンプト", emptyCopy: /主役・内容を入力すると/, filledCopy: /「プロンプトに反映」を押してください/ },
    { locale: "en" as const, pickLabel: "Pick", subjectLabel: "1. Subject", applyLabel: "Use as prompt", submitLabel: "Generate", summaryLabel: "Prompt to send", emptyCopy: /Enter a subject above to enable/, filledCopy: /choose Use as prompt/ },
  ])("shows actionable non-live guidance and preserves prompt whitespace ($locale)", async ({
    locale, pickLabel, subjectLabel, applyLabel, submitLabel, summaryLabel, emptyCopy, filledCopy,
  }) => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const multiline = "Forest cabin\n  mist   and rain\n" + "LongToken".repeat(120);
    render(
      <LocaleProvider initialLocale={locale}>
        <PromptForm mediaType="image" formId="qa-form" modelOptions={[sdxlModel]} initialValues={{ prompt: "  " + multiline + "  " }} onSubmit={onSubmit} />
      </LocaleProvider>,
    );
    await user.click(screen.getByRole("tab", { name: pickLabel }));
    const subject = screen.getByLabelText(subjectLabel);
    const apply = screen.getByRole("button", { name: applyLabel });
    const warning = screen.getByText(emptyCopy);
    const preview = screen.getByText(summaryLabel).parentElement?.querySelector("strong");
    expect(preview?.textContent).toBe(multiline);
    expect(preview?.closest("[aria-live], [role=status]")).toBeNull();
    expect(warning.id).toBe("qa-form-brief-prompt-warning");
    expect(subject.getAttribute("aria-describedby")).toBe(warning.id);
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    expect(warning.closest("[aria-live], [role=status]")).toBeNull();
    await user.click(screen.getByRole("button", { name: submitLabel }));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: multiline }));

    await user.type(subject, "Mountain sunrise");
    expect((apply as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(filledCopy).id).toBe(warning.id);
    expect(subject.getAttribute("aria-describedby")).toBe(warning.id);
    await user.click(apply);
    expect(subject.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(filledCopy)).toBeNull();
  });

  it("offers lyrics only for models that can sing", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const singer: ModelOption = {
      ...storyboardModel,
      id: "ace-music-v1-flash",
      displayName: "ACE Music V1 Flash",
      tags: ["audio", "music", "ace-music", "song"],
      defaultParams: { duration_seconds: 60 },
    };
    const instrumental: ModelOption = {
      ...singer,
      id: "musicgen-small",
      displayName: "MusicGen Small",
      tags: ["audio", "music"],
      defaultParams: { duration_seconds: 8 },
    };

    render(
      <PromptForm
        mediaType="audio"
        modelOptions={[singer, instrumental]}
        initialValues={{ modelId: "ace-music-v1-flash", prompt: "J-pop" }}
        submitLabel="Create music"
        onSubmit={handleSubmit}
      />,
    );

    await user.type(screen.getByLabelText("歌詞（任意）"), "灯台まで走れ");
    expect(screen.getByLabelText("長さ（秒）").getAttribute("max")).toBe("180");
    expect(screen.getByRole("link", { name: "ACE Music" }).getAttribute("href")).toBe(
      "https://acemusic.ai",
    );
    await user.click(screen.getByRole("button", { name: "Create music" }));
    expect(handleSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ lyrics: "灯台まで走れ" }),
    );

    await user.selectOptions(screen.getByLabelText("モデル"), "musicgen-small");
    expect(screen.queryByLabelText("歌詞（任意）")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Create music" }));
    expect(handleSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ lyrics: "" }));
  });

  it("keeps a full-length duration and credits Stability AI", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const stable: ModelOption = {
      ...storyboardModel,
      id: "stable-audio-3-medium",
      displayName: "Stable Audio 3 Medium",
      tags: ["audio", "music", "stability-ai", "full-length"],
      defaultParams: { duration_seconds: 30 },
    };
    render(
      <PromptForm
        mediaType="audio"
        modelOptions={[stable]}
        initialValues={{ modelId: stable.id, prompt: "warm piano", durationSeconds: 240 }}
        submitLabel="Create music"
        onSubmit={handleSubmit}
      />,
    );

    expect(screen.getByLabelText("長さ（秒）").getAttribute("max")).toBe("380");
    expect(screen.queryByLabelText("歌詞（任意）")).toBeNull();
    expect(screen.getByRole("link", { name: "Powered by Stability AI" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Create music" }));
    expect(handleSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ durationSeconds: 240 }),
    );
  });

  it("makes a sound effect without the music controls", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const stable: ModelOption = {
      ...storyboardModel,
      id: "stable-audio-3-medium",
      displayName: "Stable Audio 3 Medium",
      tags: ["audio", "music", "stability-ai", "full-length", "sound-effects"],
      defaultParams: { duration_seconds: 30 },
    };
    const musicOnly: ModelOption = { ...stable, id: "music-only", displayName: "Music", tags: [] };
    render(
      <PromptForm
        mediaType="audio"
        modelOptions={[stable, musicOnly]}
        initialValues={{ modelId: stable.id, durationSeconds: 240 }}
        submitLabel="Create"
        onSubmit={handleSubmit}
      />,
    );

    await user.selectOptions(screen.getByLabelText("作るもの"), "effect");
    expect((screen.getByLabelText("長さ（秒）") as HTMLInputElement).value).toBe("5");
    for (const label of ["BPM", "雰囲気", "ジャンル", "構成", "楽器"]) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
    await user.click(screen.getByRole("button", { name: "ドアを閉める音" }));
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(handleSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ soundEffect: true, durationSeconds: 3 }),
    );

    // A model without the feature falls back to music.
    await user.selectOptions(screen.getByLabelText("モデル"), musicOnly.id);
    expect(screen.queryByLabelText("作るもの")).toBeNull();
    expect(screen.getByLabelText("BPM")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(handleSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ soundEffect: false }));
  });

  it("does not submit a LoRA made for another base model", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const sdxl: ModelOption = {
      ...storyboardModel,
      id: "sdxl",
      displayName: "SDXL",
      loraBaseModel: "SDXL",
    };
    const lora = (id: string, baseModel: string | null) => ({
      id,
      displayName: id,
      path: `/loras/${id}`,
      relativePath: id,
      baseModel,
    });
    render(
      <PromptForm
        mediaType="image"
        modelOptions={[sdxl]}
        loraOptions={[lora("old", "SD 1.5"), lora("fits", "SDXL"), lora("unknown", null)]}
        initialValues={{ modelId: "sdxl", prompt: "a cat", loraPath: "/loras/old" }}
        submitLabel="Create"
        onSubmit={handleSubmit}
      />,
    );

    const option = (name: string) => screen.getByRole("option", { name }) as HTMLOptionElement;
    expect(option("old（SD 1.5 用）").disabled).toBe(true);
    expect(option("fits").disabled).toBe(false);
    expect(option("unknown").disabled).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain("SD 1.5 用");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(handleSubmit).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText("画風（LoRA）"), "/loras/fits");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(handleSubmit).toHaveBeenCalledTimes(1);
  });

  it("submits structured MusicGen composition and sampling controls", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const audioModel: ModelOption = {
      ...storyboardModel,
      id: "musicgen-small",
      displayName: "MusicGen Small",
      tags: ["audio", "music"],
      defaultParams: {
        duration_seconds: 8,
        guidance_scale: 3,
        temperature: 1,
        top_k: 250,
        top_p: 0,
      },
    };

    render(
      <PromptForm
        mediaType="audio"
        modelOptions={[audioModel]}
        initialValues={{ modelId: "musicgen-small", prompt: "tense trailer cue" }}
        submitLabel="Create music"
        onSubmit={handleSubmit}
      />,
    );

    await user.selectOptions(screen.getByLabelText("ジャンル"), "cinematic");
    await user.selectOptions(
      screen.getByLabelText("構成"),
      "intro, development, climax",
    );
    await user.clear(screen.getByLabelText("楽器"));
    await user.type(screen.getByLabelText("楽器"), "low strings, brass");
    await user.click(screen.getByRole("tab", { name: "詳細" }));
    await user.clear(screen.getByLabelText("ばらつき（Temperature）"));
    await user.type(screen.getByLabelText("ばらつき（Temperature）"), "0.8");
    await user.clear(screen.getByLabelText("Top K"));
    await user.type(screen.getByLabelText("Top K"), "180");
    await user.clear(screen.getByLabelText("Top P"));
    await user.type(screen.getByLabelText("Top P"), "0.9");
    await user.click(screen.getByRole("button", { name: "Create music" }));

    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaType: "audio",
        genre: "cinematic",
        instruments: "low strings, brass",
        structure: "intro, development, climax",
        temperature: 0.8,
        topK: 180,
        topP: 0.9,
      }),
    );
  });

  it("submits an image variation count between one and four", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();

    render(
      <PromptForm
        mediaType="image"
        modelOptions={[storyboardModel]}
        initialValues={{ prompt: "Three lighting passes" }}
        onSubmit={handleSubmit}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "詳細" }));
    await user.clear(screen.getByLabelText("作る枚数"));
    await user.type(screen.getByLabelText("作る枚数"), "3");
    await user.click(screen.getByRole("button", { name: "生成する" }));

    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ variationCount: 3 }),
    );
  });

  it("shows and submits long-form duration and stride only for long-form models", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const shortModel: ModelOption = {
      ...storyboardModel,
      id: "musicgen-small",
      displayName: "MusicGen Small",
      tags: ["audio", "music"],
      defaultParams: { duration_seconds: 8 },
    };
    const longModel: ModelOption = {
      ...storyboardModel,
      id: "musicgen-long-form",
      displayName: "MusicGen Small Long-form",
      tags: ["audio", "music", "long-form"],
      defaultParams: {
        duration_seconds: 45,
        extend_stride_seconds: 18,
      },
    };

    render(
      <PromptForm
        mediaType="audio"
        modelOptions={[shortModel, longModel]}
        initialValues={{ modelId: "musicgen-small", prompt: "long evolving cue" }}
        submitLabel="Create music"
        onSubmit={handleSubmit}
      />,
    );

    expect(screen.queryByLabelText("延長の間隔（秒）")).toBeNull();
    await user.selectOptions(screen.getByLabelText("モデル"), "musicgen-long-form");

    const duration = screen.getByLabelText("長さ（秒）") as HTMLInputElement;
    const stride = screen.getByLabelText("延長の間隔（秒）") as HTMLInputElement;
    expect(duration.min).toBe("31");
    expect(duration.max).toBe("120");
    expect(duration.value).toBe("45");
    expect(stride.min).toBe("5");
    expect(stride.max).toBe("29");
    expect(stride.value).toBe("18");

    await user.clear(duration);
    await user.type(duration, "60");
    await user.clear(stride);
    await user.type(stride, "10");
    await user.click(screen.getByRole("button", { name: "Create music" }));
    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: "musicgen-long-form",
        durationSeconds: 60,
        extendStrideSeconds: 10,
      }),
    );

    await user.selectOptions(screen.getByLabelText("モデル"), "musicgen-small");
    expect(screen.queryByLabelText("延長の間隔（秒）")).toBeNull();
    expect((screen.getByLabelText("長さ（秒）") as HTMLInputElement).max).toBe("30");
  });

  it("applies and preserves long-form defaults when it is the first available audio model", async () => {
    const user = userEvent.setup();
    const unavailableShort: ModelOption = {
      ...storyboardModel,
      id: "musicgen-small",
      displayName: "MusicGen Small",
      tags: ["audio", "music"],
      defaultParams: { duration_seconds: 8 },
      isAvailable: false,
    };
    const availableLong: ModelOption = {
      ...storyboardModel,
      id: "musicgen-long-form",
      displayName: "MusicGen Small Long-form",
      tags: ["audio", "music", "long-form"],
      defaultParams: {
        duration_seconds: 45,
        extend_stride_seconds: 18,
      },
    };

    render(
      <PromptForm
        mediaType="audio"
        modelOptions={[unavailableShort, availableLong]}
        initialValues={{ modelId: "musicgen-small" }}
      />,
    );

    await waitFor(() => {
      expect((screen.getByLabelText("モデル") as HTMLSelectElement).value).toBe(
        "musicgen-long-form",
      );
    });
    expect((screen.getByLabelText("長さ（秒）") as HTMLInputElement).value).toBe(
      "45",
    );
    expect(
      (screen.getByLabelText("延長の間隔（秒）") as HTMLInputElement).value,
    ).toBe("18");
    await user.click(screen.getByRole("button", { name: "夢見心地なループ" }));
    expect((screen.getByLabelText("長さ（秒）") as HTMLInputElement).value).toBe(
      "45",
    );
  });

  it("keeps non-preset MusicGen values visible and submits them unchanged", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();
    const audioModel: ModelOption = {
      ...storyboardModel,
      id: "musicgen-small",
      displayName: "MusicGen Small",
      tags: ["audio", "music"],
    };

    render(
      <PromptForm
        mediaType="audio"
        modelOptions={[audioModel]}
        initialValues={{
          modelId: "musicgen-small",
          prompt: "restored cue",
          mood: "warm",
          genre: "lo-fi",
          structure: "intro-outro",
        }}
        submitLabel="Create music"
        onSubmit={handleSubmit}
      />,
    );

    expect((screen.getByLabelText("雰囲気") as HTMLSelectElement).value).toBe("warm");
    expect(screen.getByRole("option", { name: "warm（復元）" })).toBeTruthy();
    expect((screen.getByLabelText("ジャンル") as HTMLSelectElement).value).toBe("lo-fi");
    expect(screen.getByRole("option", { name: "lo-fi（復元）" })).toBeTruthy();
    expect((screen.getByLabelText("構成") as HTMLSelectElement).value).toBe(
      "intro-outro",
    );
    expect(screen.getByRole("option", { name: "intro-outro（復元）" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Create music" }));

    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        mood: "warm",
        genre: "lo-fi",
        structure: "intro-outro",
      }),
    );
  });

  it("submits normalized video composer values", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();

    render(
      <PromptForm
        mediaType="video"
        modelOptions={[storyboardModel]}
        initialValues={{
          modelId: "storyboard-video",
          outputFormat: "gif",
          prompt: "verification storyboard",
          negativePrompt: "flat lighting",
          width: 320,
          height: 180,
          durationSeconds: 2,
          cameraMotion: "push-in",
          visualStyle: "storyboard",
        }}
        submitLabel="Create video"
        onSubmit={handleSubmit}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Create video" }));

    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaType: "video",
        modelId: "storyboard-video",
        prompt: "verification storyboard",
        negativePrompt: "flat lighting",
        width: 320,
        height: 180,
        durationSeconds: 2,
        cameraMotion: "push-in",
        visualStyle: "storyboard",
      }),
    );
  });

  it("names an unavailable runtime and points to the setup screen", () => {
    render(
      <PromptForm
        mediaType="video"
        modelOptions={[
          storyboardModel,
          {
            ...storyboardModel,
            id: "learned-video",
            displayName: "CogVideoX-2B",
            isAvailable: false,
            isDefault: false,
            runtimeStatus: "missing_files",
            availabilityMessage: "CogVideoX model_index.json is missing.",
          },
        ]}
        initialValues={{ modelId: "storyboard-video", outputFormat: "gif" }}
      />,
    );

    const note = screen.getByRole("status").textContent ?? "";
    expect(note).toContain("未配置: CogVideoX-2B");
    expect(note).toContain("「準備」画面");
    expect(
      (screen.getByRole("option", { name: /CogVideoX-2B/ }) as HTMLOptionElement)
        .disabled,
    ).toBe(true);
  });

  it("switches an unavailable initial model to an available local model", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();

    render(
      <PromptForm
        mediaType="video"
        modelOptions={[
          {
            ...storyboardModel,
            id: "missing-video",
            isAvailable: false,
            isDefault: true,
            runtimeStatus: "missing_files",
          },
          storyboardModel,
        ]}
        initialValues={{ modelId: "missing-video", outputFormat: "gif", prompt: "test scene" }}
        submitLabel="Create video"
        onSubmit={handleSubmit}
      />,
    );

    await waitFor(() => {
      expect((screen.getByLabelText("モデル") as HTMLSelectElement).value).toBe(
        "storyboard-video",
      );
    });
    await user.click(screen.getByRole("button", { name: "Create video" }));

    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: "storyboard-video" }),
    );
  });
});

describe("studio helpers", () => {
  it("normalizes output paths served by the API static mount", () => {
    expect(createOutputUrl("outputs/images/sample.png")).toBe(
      "http://127.0.0.1:8000/outputs/images/sample.png",
    );
    expect(createOutputUrl("/repo/Creative_AI_Studio/outputs/videos/sample.gif")).toBe(
      "http://127.0.0.1:8000/outputs/videos/sample.gif",
    );
    expect(createOutputUrl("/Users/example/CreativeOutputs/images/sample.png")).toBe(
      "http://127.0.0.1:8000/outputs/images/sample.png",
    );
    expect(createOutputUrl("outputs/issue26/audio/sample.wav")).toBe(
      "http://127.0.0.1:8000/outputs/audio/sample.wav",
    );
    expect(createOutputUrl("/repo/outputs/issue26/audio/sample.wav")).toBe(
      "http://127.0.0.1:8000/outputs/audio/sample.wav",
    );
  });

  it.each([
    ["/Volumes/Work/MyStudio/models3d/a.glb", "models3d/a.glb"],
    ["D:\\MyStudio\\text\\a.json", "text/a.json"],
    ["/Users/me/images/studio/models3d/a.glb", "models3d/a.glb"],
    ["/Users/me/exports/studio/images/a.png", "images/a.png"],
    ["/Users/me/MyStudio/exports/images/a.png", "exports/images/a.png"],
    ["/Users/me/MyStudio/exports/3d/a.glb", "exports/3d/a.glb"],
  ])("finds the served part of %s whatever the output folder is called", (path, served) => {
    expect(createOutputUrl(path)).toBe(`http://127.0.0.1:8000/outputs/${served}`);
  });

  it("builds generate and reuse payloads with project binding", () => {
    const values = {
      mediaType: "video" as const,
      modelId: "storyboard-video",
      outputFormat: "gif",
      prompt: "verification storyboard",
      negativePrompt: "flat lighting",
      imageBriefPurpose: "SNS投稿",
      imageBriefSubject: "",
      imageBriefMood: "やわらかい光",
      width: 320,
      height: 180,
      steps: 30,
      guidanceScale: 7.5,
      variationCount: 1,
      loraPath: "",
      loraScale: 0.8,
      seed: 123,
      durationSeconds: 2,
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

    expect(buildGeneratePayload(values, "project_1")).toEqual({
      prompt: "verification storyboard",
      negative_prompt: "flat lighting",
      model_id: "storyboard-video",
      seed: 123,
      project_id: "project_1",
      output_format: "gif",
      params: {
        width: 320,
        height: 180,
        duration_seconds: 2,
        camera_motion: "push-in",
        visual_style: "storyboard",
      },
    });
    expect(buildReusePayload(values, null)).toMatchObject({
      action: "variation",
      project_id: null,
      output_format: "gif",
    });
  });

  it("restores all structured MusicGen controls from a request snapshot", () => {
    expect(
      createDraftFromRequestSnapshot({
        media_type: "audio",
        prompt: "cinematic tension cue",
        negative_prompt: null,
        model_id: "musicgen-long-form",
        seed: 17,
        output_format: "wav",
        params: {
          duration_seconds: 45,
          extend_stride_seconds: 10,
          guidance_scale: 3.5,
          bpm: 84,
          mood: "dark",
          genre: "cinematic",
          instruments: "low strings, brass",
          structure: "intro, development, climax",
          temperature: 0.8,
          top_k: 180,
          top_p: 0.9,
        },
      }),
    ).toMatchObject({
      mediaType: "audio",
      genre: "cinematic",
      instruments: "low strings, brass",
      structure: "intro, development, climax",
      temperature: 0.8,
      topK: 180,
      topP: 0.9,
      extendStrideSeconds: 10,
    });
  });

  it("recognizes gif and saved video assets", () => {
    expect(isVideoAsset("outputs/videos/board.gif")).toBe(true);
    expect(isVideoAsset("outputs/videos/render.mp4")).toBe(true);
    expect(isVideoAsset("outputs/images/still.png")).toBe(false);
  });

  it("formats FastAPI validation errors for display", () => {
    expect(
      formatApiErrorDetail([
        { loc: ["body", "prompt"], msg: "Field required", type: "missing" },
        { loc: ["body", "params", "width"], msg: "Input should be a valid integer" },
      ]),
    ).toBe(
      "body.prompt: Field required; body.params.width: Input should be a valid integer",
    );
  });
});
