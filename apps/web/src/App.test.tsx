import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { LOCALE_STORAGE_KEY } from "./i18n";
import { LocaleProvider } from "./i18n/LocaleProvider";
import type { GalleryAssetDetailResponse, JobStatus } from "./studio";

const SOURCE_PROMPT = "時を巻き戻せる少女が雨の駅に立つ";

function makeVideoAsset(): GalleryAssetDetailResponse {
  return {
    asset_id: "asset_scene_1",
    job_id: "job_scene_1",
    project_id: "project_1",
    project_name: "Rewind",
    media_type: "video",
    prompt: SOURCE_PROMPT,
    model_id: "procedural-storyboard",
    output_path: "outputs/videos/scene_1.mp4",
    preview_path: null,
    created_at: "2026-09-23T00:00:00Z",
    updated_at: "2026-09-23T00:00:00Z",
    quality_score: null,
    quality_level: null,
    semantic_alignment_score: null,
    creative_alignment_score: null,
    quality_score_calibrated: null,
    semantic_alignment_score_calibrated: null,
    creative_alignment_score_calibrated: null,
    feedback_count: 0,
    average_feedback_quality: null,
    reuse_count: 0,
    export_count: 0,
    variation_index: null,
    seed: 42,
    success: true,
    batch_id: null,
    batch_label: null,
    quality_report: {},
    request_snapshot: {
      media_type: "video",
      prompt: SOURCE_PROMPT,
      negative_prompt: null,
      model_id: "procedural-storyboard",
      seed: 42,
      output_format: "mp4",
      params: { story_id: "story_1", scene_id: "scene_1", duration_seconds: 4 },
    },
    metadata: {},
    feedback_summary: {},
    export_paths: [],
    parent_asset_id: null,
    lineage: [],
    tags: [],
  };
}

type RecordedRequest = { method: string; path: string; body: unknown };

/**
 * Stand in for the local API with just enough of each response for App to
 * render its gallery and asset detail. The Story and Matrix panels get empty
 * lists; anything else gets `[]`, which no panel reads during this flow.
 */
function stubStudioApi(
  asset: GalleryAssetDetailResponse,
  learnedVideoReady?: () => boolean,
  cancelStatus?: () => JobStatus,
  imageReady = false,
  retake?: { status: () => JobStatus | "unavailable"; otherAsset: GalleryAssetDetailResponse },
): RecordedRequest[] {
  let cancelRequested = false;
  const requests: RecordedRequest[] = [];
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://studio.test");
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ method, path: url.pathname, body });

      if (url.pathname === "/health") {
        return json({ status: "ok" });
      }
      if (url.pathname === "/models") {
        // Only the weight-free storyboard and procedural mesh runtimes are
        // installed, as on a fresh checkout: image and audio have nothing usable.
        const mediaType = url.searchParams.get("media_type");
        return json({
          models:
            mediaType === "video"
              ? [
                  {
                    id: "storyboard-video",
                    display_name: "Storyboard Video",
                    media_type: "video",
                    default_params: {},
                    tags: [],
                    is_default: true,
                    is_available: true,
                    runtime_status: "ready",
                    availability_message: "",
                  },
                  ...(learnedVideoReady ? [{
                    id: "learned-video",
                    display_name: "CogVideoX-2B Local",
                    media_type: "video",
                    default_params: { output_format: "mp4", width: 720, height: 480 },
                    tags: ["learned"],
                    is_default: false,
                    is_available: learnedVideoReady(),
                    runtime_status: learnedVideoReady() ? "ready" : "missing_files",
                    availability_message: learnedVideoReady() ? "" : "Video weights are missing",
                    install_path: "/studio/models/video/cogvideox-2b",
                    supports_local_install: true,
                    download: {
                      repo_id: "zai-org/CogVideoX-2b",
                      page_url: "https://huggingface.co/zai-org/CogVideoX-2b",
                      approx_size_bytes: 13775527819,
                      license_name: "Apache-2.0",
                      license_url: "https://huggingface.co/zai-org/CogVideoX-2b/blob/main/LICENSE",
                      commercial_use: true,
                      requires_login: false,
                    },
                  }] : []),
                ]
              : mediaType === "image"
                ? [
                    {
                      id: "sdxl",
                      display_name: "SDXL Local",
                      media_type: "image",
                      default_params: {},
                      tags: [],
                      is_default: true,
                      is_available: imageReady,
                      runtime_status: imageReady ? "ready" : "missing_files",
                      availability_message: imageReady ? "" : "Diffusers model files are missing",
                      download: {
                        repo_id: "stabilityai/stable-diffusion-xl-base-1.0",
                        page_url: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0",
                        approx_size_bytes: 6979321856,
                        license_name: "CreativeML Open RAIL++-M",
                        license_url: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0",
                        commercial_use: true,
                        requires_login: false,
                      },
                    },
                  ]
                : mediaType === "3d"
                  ? [
                      {
                        id: "procedural-mesh",
                        display_name: "Procedural Mesh (no weights)",
                        media_type: "3d",
                        default_params: { shape: "auto", detail: "medium", output_format: "glb" },
                        tags: ["3d", "procedural"],
                        is_default: true,
                        is_available: true,
                        runtime_status: "ready",
                        availability_message: "",
                      },
                    ]
                  : [],
        });
      }
      if (url.pathname === "/catalog/loras") {
        return json({ items: [] });
      }
      if (url.pathname === "/metrics/summary") {
        return json({
          total_jobs: 1,
          succeeded_jobs: 1,
          failed_jobs: 0,
          running_jobs: 0,
          success_rate: 100,
          average_quality_score: null,
          average_semantic_alignment_score: null,
          average_creative_alignment_score: null,
          feedback_total: 0,
          feedback_coverage_rate: 0,
          by_media: {},
        });
      }
      if (url.pathname === "/gallery/stats") {
        return json({
          total_items: 1,
          total_by_media_type: { video: 1 },
          total_by_project: {},
          average_quality_score: null,
          total_reuse_count: 0,
          total_export_count: 0,
        });
      }
      if (url.pathname === "/gallery") {
        return json(url.searchParams.get("media_type") === asset.media_type ? [asset, ...(retake ? [retake.otherAsset] : [])] : []);
      }
      if (retake && url.pathname === `/gallery/${asset.asset_id}/export` && method === "POST") {
        return json({ export_path: "synthetic-export.png" });
      }
      if (retake && url.pathname === "/gallery/browse") {
        const items = [asset, retake.otherAsset];
        return json({ items, total: items.length, tag_counts: {}, untagged_count: items.length });
      }
      if (retake && url.pathname === `/gallery/${retake.otherAsset.asset_id}`) {
        return json(retake.otherAsset);
      }
      if (url.pathname === `/gallery/${asset.asset_id}`) {
        return json(asset);
      }
      if (url.pathname === `/gallery/${asset.asset_id}/reuse` && method === "POST") {
        return json({
          asset_id: asset.asset_id,
          job_id: "job_rerun",
          status: "queued",
          project_id: asset.project_id,
        });
      }
      if (
        url.pathname === "/jobs/job_rerun" ||
        (cancelStatus && url.pathname === "/jobs/job_rerun/cancel" && method === "POST")
      ) {
        if (url.pathname.endsWith("/cancel")) {
          cancelRequested = true;
        }
        const simulatedStatus = retake?.status();
        if (simulatedStatus === "unavailable") return Response.json({}, { status: 404 });
        return json({
          id: "job_rerun",
          media_type: asset.media_type,
          project_id: asset.project_id,
          status: simulatedStatus ?? (cancelRequested && cancelStatus ? cancelStatus() : "queued"),
          progress: 0,
          error_message: null,
          request: asset.request_snapshot,
          result: null,
          created_at: "2026-09-23T00:00:01Z",
          updated_at: "2026-09-23T00:00:01Z",
        });
      }
      if (url.pathname === "/stories" || url.pathname === "/batches") {
        return json({ items: [] });
      }
      return json([]);
    }),
  );
  return requests;
}

function findReuseRequest(
  requests: RecordedRequest[],
  asset: GalleryAssetDetailResponse,
): RecordedRequest | undefined {
  return requests.find(
    (request) =>
      request.method === "POST" && request.path === `/gallery/${asset.asset_id}/reuse`,
  );
}

describe("Gallery Reuse and rerun", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("keeps following an accepted cancellation until the worker actually stops", async () => {
    let cancelStatus: JobStatus = "cancel_requested";
    const requests = stubStudioApi(makeVideoAsset(), undefined, () => cancelStatus);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "動画" }));
    await user.click(await screen.findByRole("button", { name: "別テイクを作る" }));
    await user.click(await screen.findByRole("button", { name: "中断する" }));

    const pending = await screen.findByRole("button", { name: "中断しています..." });
    expect((pending as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("ジョブを中断しました。")).toBeNull();
    expect(requests.filter(request => request.path.endsWith("/cancel"))).toHaveLength(1);

    cancelStatus = "cancelled";
    await waitFor(() => {
      expect(screen.getByText("ジョブを中断しました。")).toBeDefined();
      expect(screen.queryByRole("button", { name: "中断しています..." })).toBeNull();
    }, { timeout: 4000 });
  });

  it("re-runs the selected asset's own request, not the composer's empty draft", async () => {
    // RC1 blocker: with the composer on the asset's media lane and its prompt
    // still empty (a Story-driven journey never touches the composer), the
    // button posted that empty draft and the job failed with
    // "Video prompt must not be empty."
    const asset = makeVideoAsset();
    const requests = stubStudioApi(asset);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "動画" }));
    await user.click(await screen.findByRole("button", { name: "同じ設定でもう一度" }));

    await waitFor(() => {
      expect(findReuseRequest(requests, asset)).toBeDefined();
    });
    // No generation fields travel: the API fills prompt, params, model and
    // format and exact seed from the asset's saved request.
    expect(requests.some((request) => request.path === "/feedback" && request.method === "POST")).toBe(false);
    expect(findReuseRequest(requests, asset)?.body).toEqual({
      action: "rerun",
      project_id: asset.project_id,
      seed_mode: "same",
    });
    expect(
      await screen.findByText("保存されたシードと設定で再試行します。"),
    ).toBeTruthy();
  });

  it("offers a new take while preventing exact retries without a saved seed", async () => {
    const asset = makeVideoAsset();
    asset.seed = null;
    asset.request_snapshot = { ...asset.request_snapshot, seed: null };
    const requests = stubStudioApi(asset);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "動画" }));
    const repeat = await screen.findByRole("button", { name: "同じ設定でもう一度" });
    expect((repeat as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/元のシードが保存されていない/)).toBeTruthy();
    expect(findReuseRequest(requests, asset)).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "別テイクを作る" }));
    await waitFor(() => expect(findReuseRequest(requests, asset)?.body).toEqual({
      action: "rerun",
      project_id: asset.project_id,
    }));
  });

  it("records the review before making an alternate take from the original request", async () => {
    const asset = makeVideoAsset();
    const requests = stubStudioApi(asset);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "動画" }));
    await user.click(await screen.findByRole("button", { name: "少し直す" }));
    await user.click(screen.getByRole("button", { name: "判定を保存して作り直す" }));
    await waitFor(() => expect(findReuseRequest(requests, asset)).toBeDefined());
    const posts = requests.filter((request) => request.method === "POST");
    expect(posts.map((request) => request.path)).toEqual(["/feedback", `/gallery/${asset.asset_id}/reuse`]);
    expect(posts[0].body).toMatchObject({ asset_id: asset.asset_id, metadata: { decision: "rerun" } });
    expect(posts[1].body).toMatchObject({ action: "rerun", prompt: SOURCE_PROMPT, seed: null });
  });

  it("saves revision feedback in an editable draft without queuing a job", async () => {
    const asset = makeVideoAsset();
    const requests = stubStudioApi(asset);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "動画" }));
    await user.click(await screen.findByRole("button", { name: "少し直す" }));
    await user.click(screen.getByRole("checkbox", { name: "色・光" }));
    await user.click(screen.getByRole("button", { name: "設定とモデルを見直す" }));
    await waitFor(() => {
      expect(requests.find(request => request.path === "/feedback" && request.method === "POST")?.body)
        .toMatchObject({ asset_id: asset.asset_id, issue_tags: ["color_lighting"] });
    });
    const prompt = await screen.findByRole("textbox", { name: "プロンプト" });
    await waitFor(() => {
      expect((prompt as HTMLTextAreaElement).value).toContain("Improve the color and lighting.");
    });
    expect(findReuseRequest(requests, asset)).toBeUndefined();
    expect(requests.some(request => request.method === "POST" && request.path.startsWith("/generate")))
      .toBe(false);
  });

  it("keeps the revision draft when opening the image creation view", async () => {
    const source = makeVideoAsset();
    const asset: GalleryAssetDetailResponse = { ...source, media_type: "image", request_snapshot: { ...source.request_snapshot!, media_type: "image", model_id: "sdxl", output_format: "png" } };
    const requests = stubStudioApi(asset, undefined, undefined, true);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "画像" }));
    await user.click(await screen.findByRole("button", { name: "少し直す" }));
    await user.click(screen.getByRole("checkbox", { name: "色・光" }));
    await user.click(screen.getByRole("button", { name: "設定とモデルを見直す" }));
    await waitFor(() => {
      expect(requests.find(request => request.path === "/feedback" && request.method === "POST")?.body)
        .toMatchObject({ asset_id: asset.asset_id, issue_tags: ["color_lighting"] });
    });
    const prompt = await screen.findByRole("textbox", { name: "プロンプト" });
    await waitFor(() => {
      expect((prompt as HTMLTextAreaElement).value).toContain("Improve the color and lighting.");
    });
    expect(findReuseRequest(requests, asset)).toBeUndefined();
    expect(requests.some(request => request.method === "POST" && request.path.startsWith("/generate")))
      .toBe(false);
  });

  it("sends composer edits as a variation once the asset was loaded into the composer", async () => {
    const asset = makeVideoAsset();
    const requests = stubStudioApi(asset);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "動画" }));
    await user.click(await screen.findByRole("button", { name: "入力欄に読み込む" }));
    const promptField = await screen.findByRole("textbox", { name: "プロンプト" });
    await waitFor(() => {
      expect((promptField as HTMLTextAreaElement).value).toBe(SOURCE_PROMPT);
    });
    await user.clear(promptField);
    await user.type(promptField, "雨上がりの駅");
    await user.click(screen.getByRole("button", { name: "編集内容で別案を作る" }));

    await waitFor(() => {
      expect(findReuseRequest(requests, asset)).toBeDefined();
    });
    expect(findReuseRequest(requests, asset)?.body).toMatchObject({
      action: "variation",
      prompt: "雨上がりの駅",
      project_id: asset.project_id,
    });
  });
});

describe("Studio screens", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.location.hash = "";
    window.localStorage.clear();
  });

  it("shows one screen at a time and keeps it in the URL hash", async () => {
    stubStudioApi(makeVideoAsset());
    const user = userEvent.setup();
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "画面" });
    expect(within(nav).getByRole("link", { name: /つくる/ }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.queryByRole("button", { name: "ストーリーを作成" })).toBeNull();

    await user.click(within(nav).getByRole("link", { name: /ストーリー/ }));

    expect(window.location.hash).toBe("#/story");
    expect(await screen.findByRole("button", { name: "ストーリーを作成" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "プロンプト" })).toBeNull();
  });

  it("opens the screen named in the hash on load", async () => {
    window.location.hash = "#/setup";
    stubStudioApi(makeVideoAsset());
    render(<App />);

    expect(await screen.findByRole("heading", { level: 1, name: "準備" })).toBeTruthy();
    // Project management and theme live on the setup screen; choosing where
    // new work is saved stays in the top bar on every screen.
    expect(screen.getByRole("heading", { name: "プロジェクト" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "画面のテーマ" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "保存先" })).toBeTruthy();
  });

  it("opens in the 紫電 palette and switches palettes or the plain themes", async () => {
    window.location.hash = "#/setup";
    stubStudioApi(makeVideoAsset());
    const user = userEvent.setup();
    render(<App />);

    const theme = await screen.findByRole("group", { name: "画面のテーマ" });
    expect(within(theme).getAllByRole("button")).toHaveLength(10);
    expect(within(theme).getByRole("button", { name: /紫電/ }).getAttribute("aria-pressed")).toBe("true");
    const root = document.documentElement;
    expect(root.dataset.flair).toBe("hud");
    expect(root.dataset.palette).toBe("shiden");
    expect(root.dataset.theme).toBe("dark");

    await user.click(within(theme).getByRole("button", { name: /白藍/ }));
    expect(root.dataset.palette).toBe("hakuai");
    expect(root.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("creative-ai-studio.theme")).toBe("hakuai");

    const plain = screen.getByRole("group", { name: "演出なしの標準表示" });
    await user.click(within(plain).getByRole("button", { name: "ダーク" }));
    expect(root.dataset.flair).toBeUndefined();
    expect(root.dataset.palette).toBeUndefined();
    expect(root.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("creative-ai-studio.theme")).toBe("dark");
  });

  it("switches the interface to English from the setup screen and remembers it", async () => {
    window.location.hash = "#/setup";
    stubStudioApi(makeVideoAsset());
    const user = userEvent.setup();
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const language = await screen.findByRole("group", { name: "言語" });
    await user.click(within(language).getByRole("button", { name: "English" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Setup" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Language" })).toBeTruthy();
    expect(
      within(screen.getByRole("group", { name: "Language" }))
        .getByRole("button", { name: "English" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(document.documentElement.lang).toBe("en");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");

    await user.click(screen.getByRole("button", { name: "日本語" }));
    expect(await screen.findByRole("heading", { level: 1, name: "準備" })).toBeTruthy();
  });
});

describe("Model readiness", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.location.hash = "";
    window.localStorage.clear();
  });

  it("opens on a media type that can generate when nobody chose one", async () => {
    stubStudioApi(makeVideoAsset());
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /動画/ }).getAttribute("aria-pressed")).toBe(
        "true",
      );
    });
    expect(screen.getByRole("button", { name: /画像/ }).textContent).toContain("準備が必要");
  });

  it("replaces the composer with one setup card for a media type without models", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "image");
    stubStudioApi(makeVideoAsset());
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "画像のモデルがまだ置かれていません" }),
    ).toBeTruthy();
    expect(screen.getByText("SDXL Local")).toBeTruthy();
    // The missing model can be fetched right here, not only on the setup screen.
    expect(screen.getByRole("button", { name: "ダウンロード…" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "プロンプト" })).toBeNull();

    await user.click(await screen.findByRole("button", { name: "動画をつくる" }));
    expect(await screen.findByRole("textbox", { name: "プロンプト" })).toBeTruthy();
    expect(window.localStorage.getItem("creative-ai-studio.media-type")).toBe("video");
  });

  it("guides video model setup, rechecks, and selects the installed model without generating", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "video");
    let ready = false;
    const requests = stubStudioApi(makeVideoAsset(), () => ready);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "ローカルAI動画を準備" }));
    expect(await screen.findByRole("heading", { name: "ローカルAI動画の準備" })).toBeTruthy();
    const videoSetup = screen.getByRole("region", { name: "ローカルAI動画の準備" });
    expect(within(videoSetup).getByRole("button", { name: "ダウンロード…" })).toBeTruthy();
    expect(screen.getByText("約 12.8 GiB")).toBeTruthy();
    expect(screen.getByText("/studio/models/video/cogvideox-2b")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "CogVideoX-2Bで作成画面へ" })).toBeNull();

    ready = true;
    await user.click(screen.getByRole("button", { name: "動画モデルを再確認" }));
    await user.click(await screen.findByRole("button", { name: "CogVideoX-2Bで作成画面へ" }));
    const model = await screen.findByLabelText("モデル") as HTMLSelectElement;
    expect(model.value).toBe("learned-video");
    expect(requests.some(({ method }) => method === "POST")).toBe(false);
  });

  it("lists every media type's readiness on the setup screen", async () => {
    window.location.hash = "#/setup";
    stubStudioApi(makeVideoAsset());
    render(<App />);

    const list = await screen.findByRole("heading", { name: "この端末で使えるもの" });
    const section = list.closest("section") as HTMLElement;
    await waitFor(() => {
      expect(within(section).getByText("Storyboard Video")).toBeTruthy();
    });
    expect(within(section).getByText("Procedural Mesh (no weights)")).toBeTruthy();
    expect(within(section).getAllByText(/準備が必要/).length).toBe(2);
    // Missing models are listed openly, not behind a collapsed section.
    expect(document.querySelector("details.setup-row__details")).toBeNull();
    expect(within(section).getByText("SDXL Local")).toBeTruthy();
  });
});

describe("Library screen", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.location.hash = "";
    window.localStorage.clear();
  });

  it("shows a failed image retake only on its original and clears it on a successful retry", async () => {
    window.location.hash = "#/library";
    window.localStorage.setItem("creative-ai-studio.media-type", "image");
    const video = makeVideoAsset();
    const original: GalleryAssetDetailResponse = {
      ...video,
      media_type: "image",
      prompt: "Original rose",
      project_id: null,
      project_name: null,
      output_path: "outputs/images/rose.png",
      request_snapshot: { ...video.request_snapshot, media_type: "image", output_format: "png" },
    };
    const other: GalleryAssetDetailResponse = { ...original, asset_id: "other_asset", job_id: "other_job", prompt: "Unrelated iris" };
    let jobStatus: JobStatus | "unavailable" = "queued";
    const requests = stubStudioApi(original, undefined, undefined, true, {
      status: () => jobStatus, otherAsset: other,
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "別テイクを作る" }));
    const warning = "画像の再生成に失敗しました。元の作品は変更されていません。";
    await waitFor(() => expect(requests.some(({ path }) => path === "/jobs/job_rerun")).toBe(true));
    expect(screen.getByText("新しいシードで別テイクを作ります。")).toBeTruthy();
    expect((screen.getByRole("button", { name: "別テイクを作る" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "リスト" }));
    await user.click(await screen.findByRole("button", { name: /Unrelated iris/ }));
    await waitFor(() => expect(screen.queryByText("新しいシードで別テイクを作ります。")).toBeNull());
    const blocked = screen.getByRole("button", { name: "別テイクを作る" }) as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);
    expect(blocked.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(blocked.getAttribute("aria-describedby")!)?.textContent)
      .toBe("処理中の生成が終わってから再試行してください。");
    expect((screen.getByRole("button", { name: "書き出す" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "プロジェクトを変更" }) as HTMLButtonElement).disabled).toBe(false);
    await user.click(blocked);
    expect(requests.filter(({ path }) => path.endsWith("/reuse"))).toHaveLength(1);

    jobStatus = "failed";
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect((screen.getByRole("button", { name: "別テイクを作る" }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(warning)).toBeNull();
    await user.click(screen.getByRole("button", { name: /Original rose/ }));
    expect((await screen.findByRole("alert")).textContent).toBe(warning);

    await user.click(screen.getByRole("button", { name: "書き出す" }));
    expect(await screen.findByText("書き出しました: synthetic-export.png")).toBeTruthy();
    expect((await screen.findByRole("alert")).textContent).toBe(warning);
    await waitFor(() => expect((screen.getByRole("button", { name: "同じ設定でもう一度" }) as HTMLButtonElement).disabled).toBe(false));

    jobStatus = "succeeded";
    await user.click(screen.getByRole("button", { name: "同じ設定でもう一度" }));
    await waitFor(() => {
      expect(screen.queryByText(warning)).toBeNull();
      expect(requests.filter(({ path }) => path === `/gallery/${original.asset_id}/reuse`).slice(-1)[0]?.body)
        .toMatchObject({ seed_mode: "same" });
    });

    jobStatus = "unavailable";
    await waitFor(() => expect((screen.getByRole("button", { name: "別テイクを作る" }) as HTMLButtonElement).disabled).toBe(false));
    await user.click(screen.getByRole("button", { name: "別テイクを作る" }));
    expect((await screen.findByRole("alert")).textContent).toBe("画像の再生成結果を確認できませんでした。");
    expect(screen.queryByText(warning)).toBeNull();
    expect((screen.getByRole("button", { name: "別テイクを作る" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("lists past assets with their detail, apart from the composer", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "video");
    window.location.hash = "#/library";
    stubStudioApi(makeVideoAsset());
    render(<App />);

    expect(await screen.findByRole("heading", { name: "判定・再利用・書き出し" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "同じ設定でもう一度" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "プロンプト" })).toBeNull();
  });
});

describe("Project scope of the gallery", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.location.hash = "";
    window.localStorage.clear();
  });

  it("does not show the previous project's assets in a project created while they load", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "video");
    window.location.hash = "#/setup";
    const asset = makeVideoAsset();
    const projectA = {
      id: "project_a",
      name: "実機確認A",
      description: "",
      status: "active",
      tags: [],
      pinned_asset_ids: [],
      asset_count: 1,
      job_count: 1,
      cover_asset_path: null,
    };
    const projectC = { ...projectA, id: "project_c", name: "実機確認C空", asset_count: 0, job_count: 0 };
    const requests = stubStudioApi({ ...asset, project_id: projectA.id });
    const studioFetch = globalThis.fetch as unknown as (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => Promise<Response>;

    // Project A's gallery answers only when the test lets it, after project C
    // already exists: the order the Mac check (v1.1.0-rc.2) ran into.
    let projectAServed = false;
    let releaseProjectA: () => void = () => undefined;
    const projectAGate = new Promise<void>((resolve) => {
      releaseProjectA = resolve;
    });
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://studio.test");
        const method = init?.method ?? "GET";
        if (url.pathname === "/projects") {
          if (method === "POST") {
            requests.push({ method, path: url.pathname, body: null });
            return json(projectC);
          }
          return json([projectA]);
        }
        if (url.pathname === "/gallery") {
          const projectId = url.searchParams.get("project_id");
          requests.push({ method, path: `/gallery?project_id=${projectId ?? ""}`, body: null });
          if (projectId === projectA.id) {
            await projectAGate;
            const response = await studioFetch(input, init);
            projectAServed = true;
            return response;
          }
          return json([]);
        }
        return studioFetch(input, init);
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    const projectSelect = await screen.findByRole("combobox", { name: "保存先" });
    await screen.findByRole("option", { name: "実機確認A（1 件）" });
    await user.selectOptions(projectSelect, projectA.id);
    await waitFor(() =>
      expect(requests.some((request) => request.path === "/gallery?project_id=project_a")).toBe(true),
    );

    await user.click(screen.getByText("新しいプロジェクト"));
    await user.type(screen.getByRole("textbox", { name: "プロジェクト名" }), projectC.name);
    await user.click(screen.getByRole("button", { name: "作成して保存先にする" }));
    await waitFor(() =>
      expect(requests.some((request) => request.path === "/gallery?project_id=project_c")).toBe(true),
    );
    // The project is selected inside a transition, so the select catches up
    // after the request for its gallery has already gone out.
    await waitFor(() => expect((projectSelect as HTMLSelectElement).value).toBe(projectC.id));

    // Project A's gallery now arrives late; it must not land on project C.
    // The gate above fixes the order (C answered, then A); waiting for the
    // late reply to be served and the event loop to drain only lets A's
    // result reach the app before the assertion.
    releaseProjectA();
    await waitFor(() => expect(projectAServed).toBe(true));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    window.location.hash = "#/library";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(await screen.findByRole("heading", { name: "判定・再利用・書き出し" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "同じ設定でもう一度" })).toBeNull();
  });

  it("shows an exported story MP4 in the library without a manual reload", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "video");
    window.location.hash = "#/story";
    const asset = makeVideoAsset();
    stubStudioApi(asset);
    const studioFetch = globalThis.fetch as unknown as (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => Promise<Response>;
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const summary = { id: "story_1", title: "雪の港", project_id: null, format: "short-video" };
    const detail = {
      story: {
        ...summary,
        logline: "小舟が星を拾う。",
        premise: "雪の港の小舟。",
        language: "ja",
        structure: "three-act",
        characters: [],
        beats: [],
        scenes: [
          {
            id: "scene_01",
            order: 0,
            heading: "雪の港",
            summary: "",
            narration: "",
            dialogue: [],
            image_prompt: "",
            image_negative: "",
            bgm_mood: "",
            duration_seconds: 4,
            camera: "static",
            bible_refs: [],
            asset_ids: { visual: "asset_visual" },
            job_ids: [],
          },
        ],
        chapters: [],
        metadata: {},
        source_job_ids: [],
      },
      missing_assets: [],
    };
    let exported = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = new URL(String(input), "http://studio.test");
        if (pathname === "/stories") return json({ items: [summary], formats: ["short-video"] });
        if (pathname === "/stories/story_1") return json(detail);
        if (pathname === "/stories/story_1/assemble") return json({ job_id: "job_export", status: "queued" });
        if (pathname === "/jobs/job_export") {
          exported = true;
          return json({ id: "job_export", status: "succeeded", media_type: "video" });
        }
        // The library is empty until the export has finished.
        if (pathname === "/gallery" && !exported) return json([]);
        return studioFetch(input, init);
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    await user.selectOptions(await screen.findByRole("combobox", { name: "編集中のストーリー" }), "story_1");
    const exportButton = await screen.findByRole("button", { name: "動画を書き出す" });
    await waitFor(() => expect((exportButton as HTMLButtonElement).disabled).toBe(false));
    await user.click(exportButton);
    await screen.findByText("動画を書き出しました。ギャラリーで確認できます。");

    window.location.hash = "#/library";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(document.querySelector('video[src*="scene_1.mp4"]')).not.toBeNull());
  });
});

describe("Composer across a reload", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.location.hash = "";
    window.localStorage.clear();
  });

  it("keeps the prompt that was being written", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "video");
    stubStudioApi(makeVideoAsset());
    const user = userEvent.setup();
    const first = render(<App />);
    await user.type(await screen.findByRole("textbox", { name: "プロンプト" }), "夕暮れの海辺");
    first.unmount();

    render(<App />);
    const prompt = await screen.findByRole("textbox", { name: "プロンプト" });
    expect((prompt as HTMLTextAreaElement).value).toBe("夕暮れの海辺");
  });

  it("follows the running job again, with the form still editable", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "video");
    window.localStorage.setItem("creative-ai-studio.active-job", "job_rerun");
    stubStudioApi(makeVideoAsset(), undefined, () => "cancelled");
    const user = userEvent.setup();
    render(<App />);

    const cancel = await screen.findByRole("button", { name: "中断する" });
    const submit = screen.getByRole("button", { name: "生成中..." });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    const prompt = screen.getByRole("textbox", { name: "プロンプト" });
    expect((prompt as HTMLTextAreaElement).disabled).toBe(false);
    // The tab title is synchronized in a passive effect after the job UI renders.
    await waitFor(() => expect(document.title).toContain("生成中 0%"));

    await user.click(cancel);
    await waitFor(() => {
      expect(window.localStorage.getItem("creative-ai-studio.active-job")).toBeNull();
    });
    await waitFor(() => expect(document.title).toBe("Creative AI Studio"));
  });

  it("keeps the saved model while the model list is still loading", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "video");
    window.localStorage.setItem(
      "creative-ai-studio.composer-drafts.v1",
      JSON.stringify({ video: { prompt: "海辺", modelId: "learned-video" } }),
    );
    stubStudioApi(makeVideoAsset(), () => true);
    render(<App />);

    await screen.findByRole("option", { name: /CogVideoX-2B Local/ });
    const model = document.querySelector<HTMLSelectElement>("select[name=modelId]");
    expect(model?.value).toBe("learned-video");
  });

  it("retries the running job when the first request after a reload fails", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "video");
    window.localStorage.setItem("creative-ai-studio.active-job", "job_rerun");
    stubStudioApi(makeVideoAsset());
    const base = globalThis.fetch;
    let failures = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/jobs/job_rerun") && failures === 0) {
          failures += 1;
          return new Response("busy", { status: 503 });
        }
        return base(input, init);
      }),
    );
    render(<App />);

    expect(
      await screen.findByRole("button", { name: "中断する" }, { timeout: 4000 }),
    ).toBeTruthy();
    expect(failures).toBe(1);
  });

  it.each([
    { name: "while it runs", firstStatus: 200, initial: "queued" as JobStatus },
    { name: "after the first request fails", firstStatus: 503, initial: "queued" as JobStatus },
    { name: "after it failed during the reload", firstStatus: 200, initial: "failed" as JobStatus },
  ])("ties a resumed image retake to its original $name", async ({ firstStatus, initial }) => {
    window.location.hash = "#/library";
    window.localStorage.setItem("creative-ai-studio.media-type", "image");
    window.localStorage.setItem("creative-ai-studio.active-job", "job_rerun");
    const video = makeVideoAsset();
    const original: GalleryAssetDetailResponse = {
      ...video,
      media_type: "image",
      prompt: "Original rose",
      project_id: null,
      project_name: null,
      request_snapshot: { ...video.request_snapshot, media_type: "image", output_format: "png" },
    };
    const other: GalleryAssetDetailResponse = {
      ...original, asset_id: "other_asset", job_id: "other_job", prompt: "Unrelated iris",
    };
    let jobStatus: JobStatus = initial;
    stubStudioApi(original, undefined, undefined, true, { status: () => jobStatus, otherAsset: other });
    const base = globalThis.fetch;
    let jobRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await base(input, init);
        if (!String(input).endsWith("/jobs/job_rerun")) return response;
        jobRequests += 1;
        if (jobRequests === 1 && firstStatus !== 200) return new Response("busy", { status: firstStatus });
        const job = await response.json();
        // What the reuse route stores with every job it queues.
        const params = { ...job.request.params, source_asset_id: original.asset_id, reuse_action: "rerun" };
        return Response.json({ ...job, request: { ...job.request, params } });
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const warning = "画像の再生成に失敗しました。元の作品は変更されていません。";
    const newTake = async () =>
      (await screen.findByRole("button", { name: "別テイクを作る" })) as HTMLButtonElement;

    if (initial === "queued") {
      await waitFor(async () => expect((await newTake()).disabled).toBe(true), { timeout: 4000 });
      expect(screen.queryByText(warning)).toBeNull();
      jobStatus = "failed";
      await act(async () => { window.dispatchEvent(new Event("online")); });
    }
    expect((await screen.findByText(warning, undefined, { timeout: 4000 })).getAttribute("role")).toBe("alert");
    await waitFor(async () => expect((await newTake()).disabled).toBe(false));
    expect(window.localStorage.getItem("creative-ai-studio.active-job")).toBeNull();

    await user.click(screen.getByRole("button", { name: "リスト" }));
    await user.click(await screen.findByRole("button", { name: /Unrelated iris/ }));
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
  });

  it.each([
    { phase: "pending initial GET", firstFailure: false, missing: false },
    { phase: "after initial 503", firstFailure: true, missing: false },
    { phase: "after initial 503 then permanent 404", firstFailure: true, missing: true },
  ])("reserves the old job tracker $phase", async ({ firstFailure, missing }) => {
    window.location.hash = "#/library";
    window.localStorage.setItem("creative-ai-studio.media-type", "image");
    window.localStorage.setItem("creative-ai-studio.active-job", "job_rerun");
    const video = makeVideoAsset();
    const original: GalleryAssetDetailResponse = {
      ...video,
      media_type: "image",
      prompt: "Original rose",
      project_id: null,
      project_name: null,
      request_snapshot: { ...video.request_snapshot, media_type: "image", output_format: "png" },
    };
    const other: GalleryAssetDetailResponse = {
      ...original, asset_id: "other_asset", job_id: "other_job", prompt: "Unrelated iris",
    };
    const requests = stubStudioApi(original, undefined, undefined, true, {
      status: () => "queued", otherAsset: other,
    });
    const base = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let jobRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await base(input, init);
        const path = new URL(String(input), "http://studio.test").pathname;
        if (path.endsWith("/reuse") && init?.method === "POST") {
          return Response.json({ asset_id: original.asset_id, job_id: "replacement_job", status: "queued", project_id: null });
        }
        if (path !== "/jobs/job_rerun") return response;
        jobRequests += 1;
        if (jobRequests === 1 && firstFailure) return new Response("busy", { status: 503 });
        await gate;
        if (missing) return new Response("not found", { status: 404 });
        const job = await response.json();
        const params = { ...job.request.params, source_asset_id: original.asset_id, reuse_action: "rerun" };
        return Response.json({ ...job, status: "failed", request: { ...job.request, params } });
      }),
    );
    const user = userEvent.setup();
    render(<App />);

    try {
      await waitFor(() => expect(jobRequests).toBeGreaterThan(0));
      await user.click(await screen.findByRole("button", { name: "少し直す" }));
      const rerun = screen.getByRole("button", { name: "判定を保存して作り直す" }) as HTMLButtonElement;
      const newTake = screen.getByRole("button", { name: "別テイクを作る" }) as HTMLButtonElement;
      expect(rerun.disabled).toBe(true);
      expect(newTake.disabled).toBe(true);
      expect((screen.getByRole("button", { name: "書き出す" }) as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByRole("button", { name: "プロジェクトを変更" }) as HTMLButtonElement).disabled).toBe(false);
      await user.click(rerun);
      await user.click(newTake);
      expect(requests.filter(({ method, path }) => method === "POST"
        && (path.endsWith("/reuse") || path === "/feedback"))).toHaveLength(0);
      expect(window.localStorage.getItem("creative-ai-studio.active-job")).toBe("job_rerun");
    } finally {
      await act(async () => {
        release();
        window.dispatchEvent(new Event("online"));
      });
    }

    if (!missing) {
      expect((await screen.findByText("画像の再生成に失敗しました。元の作品は変更されていません。")).getAttribute("role")).toBe("alert");
    }
    await waitFor(() => expect((screen.getByRole("button", { name: "別テイクを作る" }) as HTMLButtonElement).disabled).toBe(false), { timeout: 4000 });
    expect(window.localStorage.getItem("creative-ai-studio.active-job")).toBeNull();
  });

  it("sends narration to the speech endpoint without music settings", async () => {
    window.localStorage.setItem("creative-ai-studio.media-type", "audio");
    const requests = stubStudioApi(makeVideoAsset());
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://studio.test");
        if (url.pathname === "/models" && url.searchParams.get("media_type") === "audio") {
          return new Response(
            JSON.stringify({
              models: [
                {
                  id: "voicevox",
                  display_name: "VOICEVOX",
                  task_type: "text-to-speech",
                  default_params: {},
                  tags: ["tts"],
                  is_default: true,
                  is_available: true,
                },
              ],
            }),
          );
        }
        const response = await base(input, init);
        return url.pathname === "/generate/speech"
          ? new Response(JSON.stringify({ job_id: "job_rerun", status: "queued" }))
          : response;
      }),
    );
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByRole("textbox", { name: "プロンプト" }), "こんにちは");
    await user.click(screen.getByRole("button", { name: "生成する" }));
    await waitFor(() => {
      expect(requests.find((request) => request.method === "POST")).toEqual({
        method: "POST",
        path: "/generate/speech",
        body: {
          prompt: "こんにちは",
          model_id: "voicevox",
          seed: null,
          project_id: null,
          output_format: "wav",
          params: {},
        },
      });
    });
  });
});
