import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SetupPanel } from "./SetupPanel";
import type { ModelOption } from "./promptFormTypes";
import { easiestFirst, recommendedModelId, suggestedFirst } from "../lib/modelCards";
import type { ModelDownloadClient, ModelDownloadJob } from "../lib/modelDownloads";

const missingSsd: ModelOption = {
  id: "ssd-1b",
  displayName: "SSD-1B Local",
  defaultParams: {},
  tags: ["image"],
  isAvailable: false,
  isDefault: false,
  runtimeStatus: "missing_files",
  availabilityMessage: "Diffusers model files are missing: model_index.json",
  installPath: "/Users/me/Studio/models/image/ssd-1b",
  supportsLocalInstall: true,
  supportsNegativePrompt: true,
};

function renderPanel(
  onInstallLocalModel?: Parameters<typeof SetupPanel>[0]["onInstallLocalModel"],
  model: ModelOption = missingSsd,
) {
  return render(
    <SetupPanel
      modelsByMedia={{ image: [model], audio: [], video: [], "3d": [] }}
      readinessByMedia={{ image: "missing", audio: "missing", video: "missing", "3d": "missing" }}
      metrics={null}
      galleryStats={null}
      apiReachable
      onRetry={() => {}}
      onUseVideoModel={() => {}}
      isRetrying={false}
      onInstallLocalModel={onInstallLocalModel}
    />,
  );
}

function openMissing() {
  const details = document.querySelector("details");
  if (details) {
    details.open = true;
  }
}

describe("SetupPanel local model install", () => {
  afterEach(cleanup);

  it("shows the download link and the install location", () => {
    renderPanel();
    openMissing();

    expect(screen.getByRole("link", { name: "取得先を開く" }).getAttribute("href")).toBe(
      "https://huggingface.co/segmind/SSD-1B",
    );
    expect(screen.getByText("/Users/me/Studio/models/image/ssd-1b")).toBeTruthy();
    expect(screen.getByText("models/image/ssd-1b").tagName).toBe("CODE");
    expect(screen.getByText("足りないファイル: model_index.json")).toBeTruthy();
    expect(document.body.textContent).not.toContain("`");
  });

  it("links to FLUX.1-dev and says its terms must be accepted", () => {
    renderPanel(undefined, { ...missingSsd, id: "flux-1-dev", displayName: "FLUX.1-dev Local" });
    openMissing();

    expect(screen.getByRole("link", { name: "取得先を開く" }).getAttribute("href")).toBe(
      "https://huggingface.co/black-forest-labs/FLUX.1-dev",
    );
    expect(screen.getByText(/ログインと、非商用ライセンスなどの利用条件への同意が必要/)).toBeTruthy();
  });

  it("links to Animagine XL and says another anime model must be in Diffusers format", () => {
    renderPanel(undefined, { ...missingSsd, id: "anime-sdxl", displayName: "Anime SDXL Local" });
    openMissing();

    expect(screen.getByRole("link", { name: "取得先を開く" }).getAttribute("href")).toBe(
      "https://huggingface.co/cagliostrolab/animagine-xl-4.0",
    );
    expect(screen.getByText(/Diffusers 形式の一式なら使えます/)).toBeTruthy();
  });

  it("picks a folder for the right media and reports the outcome", async () => {
    const user = userEvent.setup();
    const install = vi.fn().mockResolvedValue({ status: "installed", message: "配置しました。" });
    renderPanel(install);
    openMissing();

    await user.click(screen.getByRole("button", { name: "手元のモデルを配置…" }));

    expect(install).toHaveBeenCalledWith("image", "ssd-1b", undefined, expect.any(Function));
    expect((await screen.findByRole("status")).textContent).toContain("配置しました。");
  });

  it("stays quiet when the folder dialog is cancelled", async () => {
    const user = userEvent.setup();
    const install = vi.fn().mockResolvedValue({ status: "cancelled" });
    renderPanel(install);
    openMissing();

    await user.click(screen.getByRole("button", { name: "手元のモデルを配置…" }));

    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "手元のモデルを配置…" }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks before replacing and then retries with replace", async () => {
    const user = userEvent.setup();
    const install = vi
      .fn()
      .mockResolvedValueOnce({
        status: "needs_replace",
        message: "配置先にファイルがあります。",
        sourcePath: "/Users/me/Downloads/ssd-1b",
      })
      .mockResolvedValueOnce({ status: "installed", message: "置き換えました。" });
    renderPanel(install);
    openMissing();

    await user.click(screen.getByRole("button", { name: "手元のモデルを配置…" }));
    expect((await screen.findByRole("alert")).textContent).toContain("配置先にファイルがあります。");
    await user.click(screen.getByRole("button", { name: "置き換えて配置" }));

    expect(install).toHaveBeenLastCalledWith(
      "image",
      "ssd-1b",
      { sourcePath: "/Users/me/Downloads/ssd-1b", replace: true },
      expect.any(Function),
    );
    expect((await screen.findByRole("status")).textContent).toContain("置き換えました。");
  });

  it("shows an error and keeps the button usable", async () => {
    const user = userEvent.setup();
    const install = vi.fn().mockResolvedValue({ status: "error", message: "not a complete model" });
    renderPanel(install);
    openMissing();

    await user.click(screen.getByRole("button", { name: "手元のモデルを配置…" }));

    expect((await screen.findByRole("alert")).textContent).toContain("not a complete model");
    expect(
      (screen.getByRole("button", { name: "手元のモデルを配置…" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("hides the button without a handler or for non-installable models", () => {
    const { unmount } = renderPanel(undefined);
    openMissing();
    expect(screen.queryByRole("button", { name: "手元のモデルを配置…" })).toBeNull();
    unmount();

    renderPanel(vi.fn(), { ...missingSsd, supportsLocalInstall: false });
    openMissing();
    expect(screen.queryByRole("button", { name: "手元のモデルを配置…" })).toBeNull();
  });

  it("warns to place only trusted models next to the install button", () => {
    const trust = "信頼できる配布元から入手したモデルだけを配置してください。";
    const { unmount } = renderPanel(vi.fn());
    openMissing();
    expect(screen.getByText(trust)).toBeTruthy();
    unmount();

    renderPanel(vi.fn(), { ...missingSsd, supportsLocalInstall: false });
    openMissing();
    expect(screen.queryByText(trust)).toBeNull();
  });

  it("shows why the folder chooser failed", async () => {
    const user = userEvent.setup();
    const install = vi.fn().mockResolvedValue({
      status: "error",
      message: "macOS did not allow the API to open the folder chooser. Allow it in System Settings.",
    });
    renderPanel(install);
    openMissing();

    await user.click(screen.getByRole("button", { name: "手元のモデルを配置…" }));

    expect((await screen.findByRole("alert")).textContent).toContain("System Settings");
  });

  it("asks the user to look for the folder dialog, then reports the copy", async () => {
    const picking =
      "フォルダ選択の画面で、モデルのフォルダを選んでください。見当たらない場合は、ほかのウィンドウの後ろや Dock を確認してください。";
    const copying = "コピーして確認しています。モデルが大きいと数分かかります。";
    const user = userEvent.setup();
    let reportPhase: ((phase: "picking" | "installing") => void) | undefined;
    let finish: ((value: { status: "installed"; message: string }) => void) | undefined;
    const install = vi.fn(
      (
        _media: string,
        _id: string,
        _options: unknown,
        onPhase?: (phase: "picking" | "installing") => void,
      ) => {
        reportPhase = onPhase;
        return new Promise<{ status: "installed"; message: string }>((resolve) => {
          finish = resolve;
        });
      },
    );
    renderPanel(install);
    openMissing();

    await user.click(screen.getByRole("button", { name: "手元のモデルを配置…" }));

    expect(screen.getByRole("status").textContent).toBe(picking);
    expect(screen.queryByText(copying)).toBeNull();
    expect(screen.getByRole("button", { name: "配置中…" })).toHaveProperty("disabled", true);

    act(() => reportPhase?.("installing"));
    expect(screen.getByRole("status").textContent).toBe(copying);
    expect(screen.queryByText(picking)).toBeNull();

    await act(async () => finish?.({ status: "installed", message: "配置しました。" }));
    expect(screen.getByRole("status").textContent).toContain("配置しました。");
  });

  it("goes straight to copying when replacing a folder that was already chosen", async () => {
    const copying = "コピーして確認しています。モデルが大きいと数分かかります。";
    const user = userEvent.setup();
    let finish: ((value: { status: "installed"; message: string }) => void) | undefined;
    const install = vi
      .fn()
      .mockResolvedValueOnce({
        status: "needs_replace",
        message: "配置先にファイルがあります。",
        sourcePath: "/Users/me/Downloads/ssd-1b",
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    renderPanel(install);
    openMissing();

    await user.click(screen.getByRole("button", { name: "手元のモデルを配置…" }));
    await user.click(await screen.findByRole("button", { name: "置き換えて配置" }));

    expect(screen.getByRole("status").textContent).toBe(copying);
    await act(async () => finish?.({ status: "installed", message: "置き換えました。" }));
    expect(screen.getByRole("status").textContent).toContain("置き換えました。");
  });
});

const ssdOffer = {
  repoId: "segmind/SSD-1B",
  pageUrl: "https://huggingface.co/segmind/SSD-1B",
  approxSizeBytes: 4468829801,
  licenseName: "Apache-2.0",
  licenseUrl: "https://www.apache.org/licenses/LICENSE-2.0",
  commercialUse: true,
  requiresLogin: false,
  loginCommand: null,
};

function job(overrides: Partial<ModelDownloadJob> = {}): ModelDownloadJob {
  return {
    id: "job1",
    modelId: "ssd-1b",
    mediaType: "image",
    status: "downloading",
    totalBytes: 4468829801,
    downloadedBytes: 1073741824,
    message: "Downloading.",
    errorCode: null,
    isAvailable: false,
    restartRequired: false,
    ...overrides,
  };
}

function fakeClient(overrides: Partial<ModelDownloadClient> = {}): ModelDownloadClient {
  return {
    active: vi.fn().mockResolvedValue(null),
    get: vi.fn().mockResolvedValue(job()),
    start: vi.fn().mockResolvedValue(job({ status: "preparing", downloadedBytes: 0 })),
    cancel: vi.fn().mockResolvedValue(job({ status: "cancelled" })),
    ...overrides,
  };
}

function renderDownloadPanel(
  client: ModelDownloadClient,
  model: ModelOption = { ...missingSsd, download: ssdOffer },
  onModelsChanged = vi.fn(),
) {
  render(
    <SetupPanel
      modelsByMedia={{ image: [model], audio: [], video: [], "3d": [] }}
      readinessByMedia={{ image: "missing", audio: "missing", video: "missing", "3d": "missing" }}
      metrics={null}
      galleryStats={null}
      apiReachable
      onRetry={() => {}}
      onUseVideoModel={() => {}}
      isRetrying={false}
      onInstallLocalModel={vi.fn()}
      downloadClient={client}
      onModelsChanged={onModelsChanged}
    />,
  );
  return onModelsChanged;
}

describe("SetupPanel licence-gated download", () => {
  afterEach(cleanup);

  it("shows the size and licence and keeps placing a folder as a second way", () => {
    renderDownloadPanel(fakeClient());

    expect(screen.getByText("約 4.2 GiB")).toBeTruthy();
    expect(screen.getByText("商用利用可")).toBeTruthy();
    expect(screen.getByText(/segmind\/SSD-1B · Apache-2.0/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "ダウンロード…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "手元のモデルを配置…" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "取得先を開く" })).toBeNull();
  });

  it("starts only after the licence is accepted, with that licence's name", async () => {
    const user = userEvent.setup();
    const client = fakeClient();
    renderDownloadPanel(client);

    await user.click(screen.getByRole("button", { name: "ダウンロード…" }));
    const confirm = screen.getByRole("button", { name: "同意してダウンロード" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Apache-2.0" }).getAttribute("href")).toBe(
      "https://www.apache.org/licenses/LICENSE-2.0",
    );
    expect(client.start).not.toHaveBeenCalled();

    await user.click(screen.getByRole("checkbox", { name: "利用条件を読み、同意します" }));
    await user.click(confirm);

    expect(client.start).toHaveBeenCalledWith("image", "ssd-1b", "Apache-2.0", false);
    expect(await screen.findByText("配布元を確認しています…")).toBeTruthy();
  });

  it("follows progress, then reloads the models when the files are placed", async () => {
    const user = userEvent.setup();
    const get = vi
      .fn()
      .mockResolvedValueOnce(job())
      .mockResolvedValue(job({ status: "done", downloadedBytes: 4468829801, isAvailable: true }));
    const onModelsChanged = renderDownloadPanel(fakeClient({ get }));

    await user.click(screen.getByRole("button", { name: "ダウンロード…" }));
    await user.click(screen.getByRole("checkbox", { name: "利用条件を読み、同意します" }));
    await user.click(screen.getByRole("button", { name: "同意してダウンロード" }));

    expect(await screen.findByText("1.0 / 4.2 GiB（24%）", undefined, { timeout: 3000 })).toBeTruthy();
    expect(
      await screen.findByText(/SSD-1B Local をダウンロードして配置しました/, undefined, {
        timeout: 3000,
      }),
    ).toBeTruthy();
    expect(onModelsChanged).toHaveBeenCalledWith("image");
  });

  it("picks up a download that was already running and can stop it", async () => {
    const user = userEvent.setup();
    const client = fakeClient({ active: vi.fn().mockResolvedValue(job()) });
    renderDownloadPanel(client);

    await user.click(await screen.findByRole("button", { name: "ダウンロードを中止" }));

    expect(client.cancel).toHaveBeenCalledWith("job1");
    expect(await screen.findByText(/途中のファイルは削除しました/)).toBeTruthy();
  });

  it("warns about non-commercial and sign-in licences before downloading", async () => {
    const user = userEvent.setup();
    renderDownloadPanel(fakeClient(), {
      ...missingSsd,
      id: "flux-1-dev",
      displayName: "FLUX.1 dev",
      download: { ...ssdOffer, licenseName: "FLUX.1 [dev] Non-Commercial License", commercialUse: false, requiresLogin: true, loginCommand: "/studio/venv/bin/hf auth login" },
    });

    expect(screen.getByText(/商用利用不可/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "ダウンロード…" }));
    expect(screen.getByText(/商用利用を認めていません/)).toBeTruthy();
    expect(screen.getByText("/studio/venv/bin/hf auth login")).toBeTruthy();
  });

  it("offers to replace existing files when the install location is not empty", async () => {
    const user = userEvent.setup();
    const client = fakeClient({
      start: vi
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error("The install location already has files."), {
            code: "destination_not_empty",
          }),
        )
        .mockResolvedValue(job({ status: "preparing", downloadedBytes: 0 })),
    });
    renderDownloadPanel(client);

    await user.click(screen.getByRole("button", { name: "ダウンロード…" }));
    await user.click(screen.getByRole("checkbox", { name: "利用条件を読み、同意します" }));
    await user.click(screen.getByRole("button", { name: "同意してダウンロード" }));
    await user.click(await screen.findByRole("button", { name: "置き換えてダウンロード" }));

    expect(client.start).toHaveBeenLastCalledWith("image", "ssd-1b", "Apache-2.0", true);
  });

  it("explains a failed download in plain words and keeps the original message", async () => {
    const raw = "Hugging Face could not be reached: timed out";
    renderDownloadPanel(
      fakeClient({
        active: vi.fn().mockResolvedValue(job({ status: "failed", message: raw, errorCode: "download_failed" })),
      }),
    );

    expect(await screen.findByText(/配布元（Hugging Face）に接続できませんでした/)).toBeTruthy();
    expect(screen.getByText(raw)).toBeTruthy();
  });

  it("lists models the app can fetch before the ones it cannot, lightest first", () => {
    const model = (id: string, size: number | null, requiresLogin = false): ModelOption => ({
      ...missingSsd,
      id,
      download: size === null ? null : { ...ssdOffer, approxSizeBytes: size, requiresLogin },
    });
    const order = easiestFirst([
      model("anime", null),
      model("flux", 1, true),
      model("sdxl", 7),
      model("ssd", 4),
    ]).map((entry) => entry.id);

    expect(order).toEqual(["ssd", "sdxl", "flux", "anime"]);
  });

  it("marks the default downloadable model as the one to start with", () => {
    const option = (id: string, extra: Partial<ModelOption>): ModelOption => ({
      ...missingSsd,
      id,
      displayName: id,
      download: { ...ssdOffer, requiresLogin: false },
      ...extra,
    });
    const models = [
      option("flux", { download: { ...ssdOffer, requiresLogin: true } }),
      option("ssd", {}),
      option("sdxl", { isDefault: true }),
      option("anime", { download: null }),
    ];

    expect(recommendedModelId(models)).toBe("sdxl");
    expect(suggestedFirst(models, "sdxl")[0].id).toBe("sdxl");
    // Falls back to the easiest when the default cannot be downloaded.
    expect(recommendedModelId(models.filter((model) => model.id !== "sdxl"))).toBe("ssd");
    // Nothing to recommend once a model works, or when there is no choice.
    expect(recommendedModelId([...models, option("ready", { isAvailable: true })])).toBeNull();
    expect(recommendedModelId([option("only", {})])).toBeNull();
    // A working speech engine does not hide the suggestion for music.
    expect(
      recommendedModelId([
        option("voicevox", { isAvailable: true, taskType: "text-to-speech" }),
        option("small", { taskType: "text-to-music" }),
        option("melody", { taskType: "text-to-music" }),
      ]),
    ).toBe("small");
  });

  it("keeps a model without a download source on the source link", () => {
    renderDownloadPanel(fakeClient(), { ...missingSsd, id: "anime-sdxl", displayName: "Anime SDXL", download: null });

    expect(screen.queryByRole("button", { name: "ダウンロード…" })).toBeNull();
    expect(screen.getByRole("link", { name: "取得先を開く" })).toBeTruthy();
  });
});

describe("SetupPanel first step", () => {
  afterEach(cleanup);

  const second: ModelOption = {
    ...missingSsd,
    id: "sdxl",
    displayName: "SDXL Local",
    download: { ...ssdOffer, approxSizeBytes: ssdOffer.approxSizeBytes * 2 },
  };
  const renderTwo = (client: ModelDownloadClient) =>
    render(
      <SetupPanel
        modelsByMedia={{
          image: [{ ...missingSsd, download: ssdOffer }, second],
          audio: [],
          video: [],
          "3d": [],
        }}
        readinessByMedia={{ image: "missing", audio: "missing", video: "missing", "3d": "missing" }}
        metrics={null}
        galleryStats={null}
        apiReachable
        onRetry={() => {}}
        onUseVideoModel={() => {}}
        isRetrying={false}
        onInstallLocalModel={vi.fn()}
        downloadClient={client}
      />,
    );

  it("shows the suggested model and folds the others", () => {
    renderTwo(fakeClient());

    const others = screen.getByText("ほかのモデルを見る（1 件）").closest("details");
    expect(others?.open).toBe(false);
    expect(others?.contains(screen.getByText("SDXL Local"))).toBe(true);
    expect(others?.contains(screen.getByText("SSD-1B Local"))).toBe(false);
  });

  it("unfolds the others while one of them has a download to show", async () => {
    renderTwo(
      fakeClient({ active: vi.fn().mockResolvedValue(job({ modelId: "sdxl" })) }),
    );

    await waitFor(() => {
      expect(screen.getByText("ほかのモデルを見る（1 件）").closest("details")?.open).toBe(true);
    });
  });
});

describe("SetupPanel placeholder runtimes", () => {
  afterEach(cleanup);

  const storyboard: ModelOption = {
    ...missingSsd,
    id: "storyboard-video",
    displayName: "Storyboard Video Local",
    tags: ["video", "no-weights"],
    isAvailable: true,
  };
  const realVideo: ModelOption = {
    ...storyboard,
    id: "real-video",
    displayName: "Real Video",
    tags: ["video"],
  };

  function renderVideo(models: ModelOption[]) {
    render(
      <SetupPanel
        modelsByMedia={{ image: [], audio: [], video: models, "3d": [] }}
        readinessByMedia={{ image: "missing", audio: "missing", video: "ready", "3d": "missing" }}
        metrics={null}
        galleryStats={null}
        apiReachable
        onRetry={() => {}}
        onUseVideoModel={() => {}}
        isRetrying={false}
      />,
    );
  }

  it("does not call a media type usable when it only has a no-AI runtime", () => {
    renderVideo([storyboard]);
    expect(screen.getByText("AI なし（仮の出力のみ）")).toBeTruthy();
    expect(screen.queryByText("使える")).toBeNull();
    expect(screen.getByText(/入力した内容の映像にはなりません/)).toBeTruthy();
  });

  it("calls it usable once a real model is available, and still explains the other", () => {
    renderVideo([storyboard, realVideo]);
    expect(screen.getByText("使える")).toBeTruthy();
    expect(screen.queryByText("AI なし（仮の出力のみ）")).toBeNull();
    expect(screen.getByText(/入力した内容の映像にはなりません/)).toBeTruthy();
  });
});
