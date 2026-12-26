import { hasOnlyPlaceholderModels, isPlaceholderModel, placeholderNote } from "./lib/placeholderModels";
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  PromptForm,
  type LoraOption,
  type MediaType,
  type ModelOption,
  type PromptFormSubmitValues,
} from "./components/PromptForm";
import type {
  LocalModelInstallOptions,
  LocalModelInstallOutcome,
  LocalModelInstallPhase,
} from "./components/promptFormTypes";
import { AssemblyTimelinePanel } from "./components/AssemblyTimelinePanel";
import { CastOverlay, type CastCue } from "./components/CastOverlay";
import { RankBadge } from "./components/RankBadge";
import { AssetDetailPanel, type FeedbackFormValues } from "./components/AssetDetailPanel";
import { GalleryBrowser } from "./components/GalleryBrowser";
import { LatestJobPanel } from "./components/LatestJobPanel";
import { MatrixPanel } from "./components/MatrixPanel";
import { ModelInstallList } from "./components/ModelInstallList";
import { SetupPanel } from "./components/SetupPanel";
import { BackendConnectionPanel } from "./components/BackendConnectionPanel";
import { StoryPanel } from "./components/StoryPanel";
import {
  getMediaReadiness,
  mediaKindLabels,
  pickStartingMedia,
  startingMediaOrder,
  type MediaReadiness,
  type ModelLoadState,
} from "./lib/mediaReadiness";
import { learnedVideoSetup } from "./lib/modelInstallGuide";
import { apiDownloadClient } from "./lib/modelDownloads";
import { buildGeneratePayload, buildReusePayload } from "./lib/payloads";
import {
  buildQuickReviewPrompt,
  getQuickReviewIssueOptions,
  type QuickReviewIssueTag,
} from "./lib/quickReview";
import {
  createDraftFromRequestSnapshot,
  defaultSubmitValues,
  mediaTypeLabels,
  mergeDraftWithDefaults,
  normalizeLoraOption,
  normalizeModelOption,
  terminalStatuses,
  type CreateJobResponse,
  type ExportAssetResponse,
  type FeedbackResponse,
  type GalleryAssetDetailResponse,
  type GalleryItemResponse,
  type GalleryMediaType,
  type GalleryStatsResponse,
  type JobResponse,
  type LoraCatalogResponse,
  type MetricsSummaryResponse,
  type ModelsResponse,
  type ProjectResponse,
  type RefreshStudioOptions,
  type ReuseAssetResponse,
  type InstallModelResponse,
  type PickFolderResponse,
} from "./studio";
import {
  ApiError,
  activeRuntimeName,
  describeBackendConnection,
  requestJson,
  StudioHttpError,
} from "./studioClient";
import type { BackendConnectionInfo } from "./runtime";
import { formatBackendEndpoint, formatCheckedAt } from "./lib/backendConnection";
import { useJobPolling } from "./hooks/useJobPolling";
import {
  studioViewDescriptions,
  studioViewLabels,
  studioViews,
  useStudioView,
  viewHref,
} from "./hooks/useStudioView";
import { jobStatusLabel } from "./lib/jobStatus";
import {
  readActiveJobId,
  readStoredDrafts,
  storeActiveJobId,
  storeDrafts,
} from "./lib/composerSession";
import { friendlyError } from "./lib/friendlyError";
import { StudioNotices } from "./components/StudioNotices";
import { creatorRank } from "./lib/creatorRank";
import {
  DEFAULT_THEME,
  palettes,
  parseThemeChoice,
  themeAttributes,
  type ThemeChoice,
} from "./lib/themes";
import { localeLabels, supportedLocales, useLocale, useT } from "./i18n";

const THEME_STORAGE_KEY = "creative-ai-studio.theme";

function readStoredTheme(): ThemeChoice {
  try {
    return parseThemeChoice(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}
const MEDIA_STORAGE_KEY = "creative-ai-studio.media-type";

function readStoredMediaType(): MediaType | null {
  try {
    const stored = window.localStorage.getItem(MEDIA_STORAGE_KEY);
    return stored === "image" || stored === "audio" || stored === "video" || stored === "3d"
      ? stored
      : null;
  } catch {
    return null;
  }
}

function storeMediaType(mediaType: MediaType): void {
  try {
    window.localStorage.setItem(MEDIA_STORAGE_KEY, mediaType);
  } catch {
    // Private windows can refuse storage; the choice just is not remembered.
  }
}

/**
 * Gallery assets can be `media_type: "text"` (Story surface output), but the
 * composer's reuse/quick-review/feedback flows below predate that and have no
 * text branch (no `defaultSubmitValues.text`, no text tab). Reusing a text
 * asset through the composer is out of scope here — this narrows back to the
 * type those flows already assumed.
 */
function toComposerMediaType(mediaType: GalleryMediaType): MediaType {
  return mediaType as MediaType;
}

type AssetReuseOptions = {
  action?: "rerun" | "variation" | "melody";
  sameSeed?: boolean;
  issueTags?: QuickReviewIssueTag[];
  sourceAsset?: GalleryAssetDetailResponse;
  /**
   * Where the new request's generation fields come from:
   * - "source-request": nowhere; the reuse route fills every field from the
   *   asset's saved request, so the rerun is exactly that request.
   * - "source-snapshot": the asset's saved request, edited here (quick review).
   * - "composer": the composer draft when it is on the asset's media lane,
   *   otherwise the saved request.
   */
  basis?: "source-request" | "source-snapshot" | "composer";
};

function App() {
  const t = useT();
  const { locale, setLocale } = useLocale();
  const [view, setView] = useStudioView();
  const [themeMode, setThemeMode] = useState<ThemeChoice>(readStoredTheme);
  const themeFlair = themeAttributes(themeMode).palette !== null;
  const [castCue, setCastCue] = useState<CastCue | null>(null);
  const castCueId = useRef(0);
  const lastRankLevel = useRef<number | null>(null);
  const cast = useCallback((kind: CastCue["kind"], extra: Partial<CastCue> = {}) => {
    castCueId.current += 1;
    setCastCue({ id: castCueId.current, kind, ...extra });
  }, []);
  const clearCast = useCallback(() => setCastCue(null), []);
  const [mediaType, setMediaTypeState] = useState<MediaType>(
    () => readStoredMediaType() ?? "image",
  );
  // Once someone picks a media type (or the studio picked a working one for
  // them), stop moving the composer on its own.
  const [mediaDecided, setMediaDecided] = useState(() => readStoredMediaType() !== null);
  const setMediaType = useCallback((next: MediaType) => {
    setMediaDecided(true);
    storeMediaType(next);
    setMediaTypeState(next);
  }, []);
  const [composerRevision, setComposerRevision] = useState(0);
  const [modelOptionsByMedia, setModelOptionsByMedia] = useState<
    Record<MediaType, ModelOption[]>
  >({
    image: [],
    audio: [],
    video: [],
    "3d": [],
  });
  const [storyWritesFromTemplate, setStoryWritesFromTemplate] = useState(false);
  const [modelLoadState, setModelLoadState] = useState<Record<MediaType, ModelLoadState>>({
    image: "idle",
    audio: "idle",
    video: "idle",
    "3d": "idle",
  });
  const [loraOptions, setLoraOptions] = useState<LoraOption[]>([]);
  const [drafts, setDrafts] = useState<Record<MediaType, Partial<PromptFormSubmitValues>>>(
    () => readStoredDrafts(defaultSubmitValues),
  );
  useEffect(() => storeDrafts(drafts, defaultSubmitValues), [drafts]);
  // The gallery asset each composer lane's draft was loaded from. Only such a
  // draft stands in for its asset on "Reuse and rerun"; any other draft may be
  // empty or belong to something else entirely.
  const [composerAssetIds, setComposerAssetIds] = useState<
    Partial<Record<MediaType, string>>
  >({});
  const [projects, setProjects] = useState<ProjectResponse[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDescription, setNewProjectDescription] = useState("");
  const [projectStatusDraft, setProjectStatusDraft] = useState("active");
  const [projectTagsDraft, setProjectTagsDraft] = useState("");
  const galleryFiltersRef = useRef({
    projectId: selectedProjectId,
    search: "",
    batchId: null as string | null,
  });
  const refreshSeqRef = useRef(0);
  // Bumped when the story panel saves an asset. Refreshing from an effect rather
  // than from the panel's callback keeps the reload on the media type that is
  // selected when the job finishes, not the one selected when it was started.
  const [savedAssetRevision, setSavedAssetRevision] = useState(0);
  useLayoutEffect(() => {
    galleryFiltersRef.current = {
      projectId: selectedProjectId,
      search: "",
      batchId: null as string | null,
    };
  }, [selectedProjectId]);
  const [galleryItems, setGalleryItems] = useState<GalleryItemResponse[]>([]);
  const [galleryStats, setGalleryStats] = useState<GalleryStatsResponse | null>(null);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [selectedAssetDetail, setSelectedAssetDetail] =
    useState<GalleryAssetDetailResponse | null>(null);
  const [selectedAssetProjectId, setSelectedAssetProjectId] = useState("");
  const [metrics, setMetrics] = useState<MetricsSummaryResponse | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAssetBusy, setIsAssetBusy] = useState(false);
  const [isProjectBusy, setIsProjectBusy] = useState(false);
  const [isFeedbackBusy, setIsFeedbackBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [assetMessage, setAssetMessage] = useState<string | null>(null);
  const [imageRetake, setImageRetake] = useState<{
    assetId: string;
    jobId: string;
    /** null when picked up after a reload: the job does not record it. */
    sameSeed: boolean | null;
    status: "pending" | "failed" | "unavailable";
  } | null>(null);
  // This app has one composer job tracker. Reserve it before a source-image
  // retake POST and keep it reserved until that exact job settles.
  const imageRetakeLock = useRef<{ jobId: string | null } | null>(null);
  const generationStarting = useRef(false);
  const jobPresentationEpoch = useRef(0);
  function settleImageRetake(jobId: string, status: "failed" | "unavailable" | "done"): void {
    if (imageRetakeLock.current?.jobId !== jobId) return;
    imageRetakeLock.current = null;
    setImageRetake((current) => current?.jobId === jobId
      ? status === "done" ? null : { ...current, status }
      : current);
  }
  // After a reload the job itself says which work it is a retake of.
  function resumeImageRetake(job: JobResponse): void {
    const { source_asset_id: assetId, reuse_action: reuseAction } = job.request?.params ?? {};
    if (job.media_type !== "image" || reuseAction !== "rerun" || typeof assetId !== "string") return;
    if (!terminalStatuses.has(job.status)) {
      imageRetakeLock.current = { jobId: job.id };
      setImageRetake({ assetId, jobId: job.id, sameSeed: null, status: "pending" });
    } else if (job.status === "failed") {
      setImageRetake({ assetId, jobId: job.id, sameSeed: null, status: "failed" });
    }
  }
  // Reserve the single composer tracker while an old job is identified.
  // The initial GET may still be pending, or polling may be retrying it.
  const jobToResume = useRef(readActiveJobId());
  const unidentifiedResumedJobId = useRef<string | null>(null);
  const [isResumingJob, setIsResumingJob] = useState(() => readActiveJobId() !== null);
  function unresolvedResumeJobId(): string | null {
    return jobToResume.current ?? unidentifiedResumedJobId.current;
  }
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [apiReachable, setApiReachable] = useState<boolean | null>(null);
  const [lastHealthCheckAt, setLastHealthCheckAt] = useState<Date | null>(null);
  const [backendInfo, setBackendInfo] = useState<BackendConnectionInfo | null>(null);
  const isDesktopRuntime = activeRuntimeName() === "desktop";
  // Shared by the two story panels, and kept while another screen is open.
  const [storySync, setStorySync] = useState({ storyId: "", revision: 0 });
  const [timelineRevision, setTimelineRevision] = useState(0);
  const handleStoryUpdated = useCallback((storyId: string) => {
    setStorySync((current) => ({ storyId, revision: current.revision + 1 }));
  }, []);
  const clearError = useCallback(() => setErrorMessage(null), []);
  const clearAssetMessage = useCallback(() => setAssetMessage(null), []);
  const { latestJob, setLatestJob, activeJobId, setActiveJobId, loadJob } = useJobPolling({
    captureJobUpdateGuard: (jobId) => {
      const epoch = jobPresentationEpoch.current;
      return () => epoch === jobPresentationEpoch.current
        && (!imageRetakeLock.current || imageRetakeLock.current.jobId === jobId)
        && (!unresolvedResumeJobId() || unresolvedResumeJobId() === jobId);
    },
    onJobUpdate: async (payload, refreshAfterFinish) => {
      if (imageRetakeLock.current && imageRetakeLock.current.jobId !== payload.id) return;
      if (unidentifiedResumedJobId.current === payload.id) {
        unidentifiedResumedJobId.current = null;
        setIsResumingJob(false);
        resumeImageRetake(payload);
      }
      if (terminalStatuses.has(payload.status)) {
        settleImageRetake(payload.id, payload.status === "failed" ? "failed" : "done");
        setIsSubmitting(false);
        if (payload.status === "succeeded" && refreshAfterFinish) {
          cast("complete");
        }
        setStatusMessage(
          payload.status === "succeeded"
            ? t("生成が終わりました。")
            : payload.status === "cancelled"
              ? t("ジョブを中断しました。")
              : payload.error_message
                ? friendlyError(payload.error_message, t)
                : t("ジョブは{status}になりました。", { status: t(jobStatusLabel(payload.status)) }),
        );
        if (refreshAfterFinish) {
          await refreshStudio(
            payload.media_type,
            payload.status === "succeeded" ? { preferredJobId: payload.id } : {},
          );
          await loadProjects();
        }
      } else {
        setStatusMessage(t("{status}…", { status: t(jobStatusLabel(payload.status)) }));
      }
    },
    onJobError: (error, retryable, jobId) => {
      if (imageRetakeLock.current && imageRetakeLock.current.jobId !== jobId) return;
      if (retryable) {
        setStatusMessage(t("ジョブの進捗を再確認できるまで、追跡を保持します。"));
        return;
      }
      if (unidentifiedResumedJobId.current === jobId) {
        unidentifiedResumedJobId.current = null;
        setIsResumingJob(false);
      }
      const wasImageRetake = imageRetakeLock.current?.jobId === jobId;
      settleImageRetake(jobId, "unavailable");
      setIsSubmitting(false);
      if (wasImageRetake) {
        setStatusMessage(t("画像の再生成結果を確認できませんでした。"));
      } else {
        setErrorMessage(error instanceof Error ? error.message : t("ジョブの状態を読み込めませんでした。"));
      }
    },
  });

  const selectedImageRetake = imageRetake?.assetId === selectedAssetDetail?.asset_id
    ? imageRetake
    : null;
  const selectedRetakeNotice = selectedImageRetake
    ? selectedImageRetake.status === "failed"
      ? t("画像の再生成に失敗しました。元の作品は変更されていません。")
      : selectedImageRetake.status === "unavailable"
        ? t("画像の再生成結果を確認できませんでした。")
        : selectedImageRetake.sameSeed === null
          ? null
          : selectedImageRetake.sameSeed
          ? t("保存されたシードと設定で再試行します。")
          : t("新しいシードで別テイクを作ります。")
    : null;

  // A reload (or a closed desktop window) must not lose a job that can take
  // minutes: pick the last tracked one up again as soon as the API answers.
  useEffect(() => {
    if (activeJobId) {
      jobToResume.current = null;
      storeActiveJobId(activeJobId);
    } else if (!jobToResume.current) {
      storeActiveJobId(null);
    }
  }, [activeJobId]);
  useEffect(() => {
    const jobId = jobToResume.current;
    if (!apiReachable || !jobId) {
      return;
    }
    void requestJson<JobResponse>(`/jobs/${jobId}`)
      .then((job) => {
        // Someone may have started another job while this was loading.
        if (jobToResume.current !== jobId) {
          return;
        }
        jobToResume.current = null;
        setIsResumingJob(false);
        setLatestJob(job);
        resumeImageRetake(job);
        if (terminalStatuses.has(job.status)) {
          storeActiveJobId(null);
          return;
        }
        setIsSubmitting(true);
        setActiveJobId(job.id);
        setStatusMessage(t("{status}…", { status: t(jobStatusLabel(job.status)) }));
      })
      .catch((error: unknown) => {
        if (jobToResume.current !== jobId) {
          return;
        }
        // Forget a job the API no longer has.
        if (error instanceof StudioHttpError && error.status === 404) {
          jobToResume.current = null;
          setIsResumingJob(false);
          storeActiveJobId(null);
          return;
        }
        // Anything else may pass: polling retries and reports it from here.
        unidentifiedResumedJobId.current = jobId;
        setIsSubmitting(true);
        setActiveJobId(jobId);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiReachable]);

  // Generation can take minutes, so the browser tab says how it is going.
  const runningProgress =
    latestJob && !terminalStatuses.has(latestJob.status)
      ? Math.round(Math.min(1, Math.max(0, latestJob.progress)) * 100)
      : null;
  useEffect(() => {
    document.title =
      runningProgress === null
        ? "Creative AI Studio"
        : `${t("生成中 {percent}%", { percent: runningProgress })} - Creative AI Studio`;
  }, [runningProgress, t]);

  const isSpeechModel = (modelId: string): boolean =>
    modelOptionsByMedia.audio.some(
      (model) => model.id === modelId && model.taskType === "text-to-speech",
    );
  const activeModels = modelOptionsByMedia[mediaType];
  const readinessByMedia: Record<MediaType, MediaReadiness> = {
    image: getMediaReadiness(modelLoadState.image, modelOptionsByMedia.image),
    audio: getMediaReadiness(modelLoadState.audio, modelOptionsByMedia.audio),
    video: getMediaReadiness(modelLoadState.video, modelOptionsByMedia.video),
    "3d": getMediaReadiness(modelLoadState["3d"], modelOptionsByMedia["3d"]),
  };
  if (!mediaDecided) {
    // Adjusting state while rendering (not in an effect) avoids painting the
    // unusable lane first: open on a media type that can actually generate.
    const startingMedia = pickStartingMedia(mediaType, readinessByMedia);
    if (startingMedia !== null) {
      setMediaDecided(true);
      if (startingMedia !== mediaType) {
        setMediaTypeState(startingMedia);
      }
    }
  }
  const readyAlternatives = startingMediaOrder.filter(
    (media) => media !== mediaType && readinessByMedia[media] === "ready",
  );
  // A job that named no model ran the media type's default.
  const latestJobModel = latestJob
    ? (modelOptionsByMedia[latestJob.media_type as MediaType] ?? []).find((model) =>
        latestJob.request.model_id
          ? model.id === latestJob.request.model_id
          : model.isDefault,
      )
    : undefined;
  const latestJobPlaceholderNote =
    latestJob && isPlaceholderModel(latestJobModel)
      ? t(placeholderNote(latestJob.media_type as MediaType))
      : null;
  const activeModelLoadState = modelLoadState[mediaType];
  const activeDraft = drafts[mediaType] ?? defaultSubmitValues[mediaType];
  const selectedModelAvailable = activeModels.some(
    (model) => model.id === activeDraft.modelId && model.isAvailable,
  );
  const activeAvailableModelCount = activeModels.filter((model) => model.isAvailable).length;
  const selectedAudioModel = modelOptionsByMedia.audio.find(
    (model) => model.id === drafts.audio.modelId,
  );
  const canConditionMelody =
    mediaType === "audio" &&
    selectedAssetDetail?.media_type === "audio" &&
    /\.wav$/i.test(selectedAssetDetail.output_path) &&
    Boolean(
      selectedAudioModel?.isAvailable &&
        selectedAudioModel.tags.includes("melody-conditioning"),
    );
  const melodyConditioningMessage = canConditionMelody
    ? t("この WAV を参照して {model} で作ります。", { model: selectedAudioModel?.displayName ?? t("選んだモデル") })
    : mediaType !== "audio"
      ? t("メロディ参照は「音声」に切り替えると使えます。")
      : !selectedAudioModel?.tags.includes("melody-conditioning")
        ? t("音声の入力欄で、メロディ参照に対応したモデルを選んでください。")
        : !selectedAudioModel.isAvailable
          ? selectedAudioModel.availabilityMessage || t("選んだメロディ参照モデルは使えません。")
          : t("メロディ参照にはライブラリの WAV が必要です。");
  const readinessState =
    apiReachable === null
      ? "checking"
      : apiReachable === false
        ? "offline"
        : activeModelLoadState === "idle" || activeModelLoadState === "loading"
          ? "models-loading"
          : activeModelLoadState === "error"
            ? "models-error"
            : activeAvailableModelCount > 0
              ? "ready"
              : "models-unavailable";
  const readinessCopy =
    readinessState === "ready" && hasOnlyPlaceholderModels(activeModels)
      ? t(placeholderNote(mediaType))
      : readinessState === "ready"
      ? t("{media}モデル {count} 件を利用できます。初回生成は準備に時間がかかる場合があります。", { media: t(mediaKindLabels[mediaType]), count: activeAvailableModelCount })
      : readinessState === "models-loading"
        ? t("{media}モデルを読み込んでいます。", { media: t(mediaKindLabels[mediaType]) })
        : readinessState === "models-unavailable"
          ? t("利用可能な{media}モデルがありません。モデルを配置してから再試行してください。", { media: t(mediaKindLabels[mediaType]) })
          : readinessState === "models-error"
            ? t("{media}モデルの一覧を読み込めません。再試行してください。", { media: t(mediaKindLabels[mediaType]) })
            : readinessState === "offline"
              ? isDesktopRuntime
                ? t("API に接続できません。API が起動しているか、接続先の設定を確認してから「再試行」を押してください。このアプリは、Studio フォルダの場所が分かるときだけ API を自動で起動します。")
                : t("API に接続できません。./scripts/start_studio.sh の起動状態を確認してください。")
              : t("API とローカルモデルを確認しています。");
  const generationGateMessage =
    readinessState !== "ready"
      ? readinessCopy
      : !selectedModelAvailable
        ? t("選択中のモデルは利用できません。利用可能なモデルを選択してください。")
        : null;
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? null;
  const handleDraftChange = useCallback(
    (nextDraft: Partial<PromptFormSubmitValues>) => {
      setDrafts((current) => {
        const currentDraft = current[mediaType];
        if (JSON.stringify(currentDraft) === JSON.stringify(nextDraft)) {
          return current;
        }

        return {
          ...current,
          [mediaType]: nextDraft,
        };
      });
    },
    [mediaType],
  );
  const loadDraftIntoComposer = useCallback(
    (targetMedia: MediaType, nextDraft: Partial<PromptFormSubmitValues>) => {
      setDrafts((current) => ({
        ...current,
        [targetMedia]: {
          ...current[targetMedia],
          ...nextDraft,
          mediaType: targetMedia,
        },
      }));
      setComposerAssetIds((current) => ({ ...current, [targetMedia]: undefined }));
      setMediaType(targetMedia);
      setComposerRevision((current) => current + 1);
    },
    [setMediaType],
  );

  useEffect(() => {
    const root = document.documentElement;
    const { theme, palette } = themeAttributes(themeMode);
    root.dataset.theme = theme;
    if (palette) {
      root.dataset.flair = "hud";
      root.dataset.palette = palette;
    } else {
      delete root.dataset.flair;
      delete root.dataset.palette;
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {
      // Storage can be unavailable (private mode); the choice still applies.
    }
  }, [themeMode]);

  // Celebrate a new creator level once the finished count crosses a threshold.
  const finishedCount = metrics ? metrics.succeeded_jobs : null;
  useEffect(() => {
    if (finishedCount === null) {
      return;
    }
    const rank = creatorRank(finishedCount);
    const previous = lastRankLevel.current;
    lastRankLevel.current = rank.level;
    if (previous !== null && rank.level > previous) {
      setStatusMessage(
        t("創作レベルが {level} に上がりました。称号「{title}」を手に入れました。", {
          level: rank.level,
          title: t(rank.title),
        }),
      );
      cast("levelup", { level: rank.level, title: rank.title });
    }
    // Only a change in the finished count should trigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedCount]);

  useEffect(() => {
    void loadReadiness();
    const timer = window.setInterval(() => {
      void loadReadiness();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  async function loadReadiness(): Promise<boolean> {
    try {
      const payload = await requestJson<{ status: string }>("/health");
      const isReachable = payload.status === "ok";
      setApiReachable(isReachable);
      return isReachable;
    } catch {
      setApiReachable(false);
      return false;
    } finally {
      setLastHealthCheckAt(new Date());
    }
  }

  /** Re-read where requests go (on desktop: the shell's current config). */
  async function refreshBackendInfo(): Promise<void> {
    try {
      setBackendInfo(await describeBackendConnection());
    } catch {
      // Keep the last known endpoint; the health check reports the outage.
    }
  }

  useEffect(() => {
    void refreshBackendInfo();
  }, []);

  useEffect(() => {
    if (!apiReachable) {
      return;
    }
    void loadProjects();
    void loadLoras();
    // Every lane, not just the composer's, so the media switch and the setup
    // screen can say what works on this machine.
    for (const media of startingMediaOrder) {
      void loadModels(media);
    }
  }, [apiReachable]);


  useEffect(() => {
    if (!apiReachable) {
      return;
    }
    void loadModels(mediaType);
    void refreshStudio(mediaType);
  }, [apiReachable, mediaType]);

  useEffect(() => {
    if (!apiReachable) {
      return;
    }
    void refreshStudio(mediaType);
  }, [apiReachable, selectedProjectId, savedAssetRevision]);

  useEffect(() => {
    setProjectStatusDraft(selectedProject?.status ?? "active");
    setProjectTagsDraft(selectedProject?.tags.join(", ") ?? "");
  }, [selectedProject]);

  async function loadProjects(): Promise<void> {
    try {
      const payload = await requestJson<ProjectResponse[]>("/projects");
      startTransition(() => {
        setProjects(payload);
      });
    } catch (error) {
      console.error(error);
    }
  }

  async function loadLoras(): Promise<void> {
    try {
      const payload = await requestJson<LoraCatalogResponse>("/catalog/loras");
      startTransition(() => {
        setLoraOptions(payload.items.map(normalizeLoraOption));
      });
    } catch (error) {
      console.error(error);
    }
  }

  // The story screen always writes with the server's default text model.
  useEffect(() => {
    if (view !== "story") {
      return undefined;
    }
    let isCurrent = true;
    void requestJson<ModelsResponse>("/models?media_type=text")
      .then((payload) => {
        if (isCurrent) {
          const textModel = payload.models.map(normalizeModelOption).find((model) => model.isDefault);
          setStoryWritesFromTemplate(isPlaceholderModel(textModel));
        }
      })
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
  }, [view, apiReachable]);

  async function loadModels(targetMediaType: MediaType): Promise<void> {
    setModelLoadState((current) => ({
      ...current,
      [targetMediaType]: "loading",
    }));
    try {
      const payload = await requestJson<ModelsResponse>(
        `/models?media_type=${encodeURIComponent(targetMediaType)}`,
      );
      const nextModels = payload.models.map(normalizeModelOption);
      setReadinessError(null);
      startTransition(() => {
        setModelOptionsByMedia((current) => ({
          ...current,
          [targetMediaType]: nextModels,
        }));
        setModelLoadState((current) => ({
          ...current,
          [targetMediaType]: "loaded",
        }));
        setDrafts((current) => {
          const currentDraft = current[targetMediaType] ?? defaultSubmitValues[targetMediaType];
          const currentModelId =
            typeof currentDraft.modelId === "string" ? currentDraft.modelId : "";
          if (
            currentModelId &&
            nextModels.some(
              (option) => option.id === currentModelId && option.isAvailable,
            )
          ) {
            return current;
          }

          const preferredModel =
            nextModels.find((option) => option.isAvailable && option.isDefault) ??
            nextModels.find((option) => option.isAvailable);
          if (!preferredModel && !currentModelId) {
            return current;
          }

          return {
            ...current,
            [targetMediaType]: {
              ...currentDraft,
              mediaType: targetMediaType,
              modelId: preferredModel?.id ?? "",
            },
          };
        });
      });
    } catch (error) {
      setModelLoadState((current) => ({
        ...current,
        [targetMediaType]: "error",
      }));
      // Translated at render time so this loader stays free of reactive values.
      setReadinessError(error instanceof Error ? error.message : "モデル一覧を読み込めませんでした。");
    }
  }

  async function handleReadinessRetry(): Promise<void> {
    setReadinessError(null);
    // A manual retry also picks up an edited `.env` or saved URL on desktop.
    await refreshBackendInfo();
    const isReachable = await loadReadiness();
    if (isReachable) {
      await Promise.all(startingMediaOrder.map((media) => loadModels(media)));
    }
  }

  async function handleInstallLocalModel(
    media: MediaType,
    modelId: string,
    options?: LocalModelInstallOptions,
    onPhase?: (phase: LocalModelInstallPhase) => void,
  ): Promise<LocalModelInstallOutcome> {
    let sourcePath = options?.sourcePath ?? "";
    try {
      if (!sourcePath) {
        const picked = await requestJson<PickFolderResponse>("/models/pick-folder", {
          method: "POST",
        });
        if (!picked.path) {
          return { status: "cancelled" };
        }
        sourcePath = picked.path;
      }
      onPhase?.("installing");
      const result = await requestJson<InstallModelResponse>(
        `/models/${encodeURIComponent(modelId)}/install`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source_path: sourcePath,
            media_type: media,
            replace: options?.replace ?? false,
          }),
        },
      );
      await loadModels(media);
      const moved = result.replaced_to
        ? t("もとのファイルは {path} に移しました。", { path: result.replaced_to })
        : "";
      const restart = result.restart_required
        ? t("このモデルは使用中だったため、新しいファイルは API を再起動すると使われます。")
        : "";
      const message =
        (result.is_available
          ? t("{id} を配置しました。使えるようになりました。", { id: modelId })
          : t("{id} を配置しましたが、まだ使えません: {reason}", {
              id: modelId,
              reason: result.availability_message,
            })) +
        moved +
        restart;
      return { status: "installed", message };
    } catch (error) {
      if (error instanceof ApiError && error.code === "destination_not_empty") {
        return { status: "needs_replace", message: error.message, sourcePath };
      }
      if (error instanceof ApiError && error.code === "picker_timeout") {
        return { status: "error", message: t("時間切れになりました。もう一度押してください。") };
      }
      if (error instanceof ApiError && error.code === "model_in_use") {
        return {
          status: "error",
          message: t("このモデルは読み込み中か生成中です。終わってからもう一度配置してください。"),
        };
      }
      return {
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** A new endpoint was saved: reload everything from the new backend. */
  async function handleBackendSaved(info: BackendConnectionInfo): Promise<void> {
    setBackendInfo(info);
    // Passing through `null` makes the reachable effects run again even when
    // the old and new backends are both up, so lists come from the new one.
    setApiReachable(null);
    await handleReadinessRetry();
  }

  async function loadAssetDetail(assetId: string): Promise<void> {
    try {
      const payload = await requestJson<GalleryAssetDetailResponse>(`/gallery/${assetId}`);
      startTransition(() => {
        setSelectedAssetId(payload.asset_id);
        setSelectedAssetDetail(payload);
        setSelectedAssetProjectId(payload.project_id ?? "");
      });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("成果物の詳細を読み込めませんでした。"));
    }
  }

  async function refreshStudio(
    targetMediaType: MediaType,
    options: RefreshStudioOptions = {},
  ): Promise<void> {
    // Many callers hold a closure from an earlier render (job polling, the
    // story and matrix panels, project creation right before its re-render),
    // so read the gallery filters from the ref, never from this closure, and
    // drop any response that a later refresh has already superseded: a slow
    // reply for the previous project must not land on the one just selected.
    const requestSeq = ++refreshSeqRef.current;
    const filters = galleryFiltersRef.current;
    try {
      const galleryQuery = new URLSearchParams({
        media_type: targetMediaType,
        limit: "8",
      });
      if (filters.projectId) {
        galleryQuery.set("project_id", filters.projectId);
      }
      if (filters.search.trim()) {
        galleryQuery.set("q", filters.search.trim());
      }
      if (filters.batchId) {
        galleryQuery.set("batch_id", filters.batchId);
      }
      const [galleryPayload, metricsPayload, galleryStatsPayload] = await Promise.all([
        requestJson<GalleryItemResponse[]>(`/gallery?${galleryQuery.toString()}`),
        requestJson<MetricsSummaryResponse>("/metrics/summary"),
        requestJson<GalleryStatsResponse>("/gallery/stats"),
      ]);

      let detailPayload: GalleryAssetDetailResponse | null = null;
      let nextAssetId: string | null = null;

      if (options.preferredJobId) {
        try {
          detailPayload = await requestJson<GalleryAssetDetailResponse>(
            `/gallery/job/${options.preferredJobId}`,
          );
          nextAssetId = detailPayload.asset_id;
        } catch (error) {
          console.error(error);
        }
      }

      if (detailPayload === null) {
        const candidateAssetId =
          options.preferredAssetId && galleryPayload.some((item) => item.asset_id === options.preferredAssetId)
            ? options.preferredAssetId
            : galleryPayload.some((item) => item.asset_id === selectedAssetId)
              ? selectedAssetId
              : galleryPayload[0]?.asset_id ?? null;

        if (candidateAssetId) {
          detailPayload = await requestJson<GalleryAssetDetailResponse>(
            `/gallery/${candidateAssetId}`,
          );
          nextAssetId = candidateAssetId;
        }
      }

      const resolvedGalleryPayload =
        detailPayload && !galleryPayload.some((item) => item.asset_id === detailPayload.asset_id)
          ? [detailPayload, ...galleryPayload].slice(0, 8)
          : galleryPayload;

      if (requestSeq !== refreshSeqRef.current) {
        return;
      }

      startTransition(() => {
        setGalleryItems(resolvedGalleryPayload);
        setMetrics(metricsPayload);
        setGalleryStats(galleryStatsPayload);
        setSelectedAssetId(nextAssetId);
        setSelectedAssetDetail(detailPayload);
        setSelectedAssetProjectId(detailPayload?.project_id ?? "");
      });
    } catch (error) {
      if (requestSeq !== refreshSeqRef.current) {
        return;
      }
      setErrorMessage(error instanceof Error ? error.message : t("最新の状態を読み込めませんでした。"));
    }
  }

  /**
   * Poll a job until it reaches a terminal status and return that status.
   *
   * The story and matrix panels drive their own multi-step flows, so they need to
   * wait on a job without taking over the composer's own submit state.
   */
  async function awaitJobCompletion(jobId: string): Promise<string> {
    const intervalMs = 1200;
    for (;;) {
      try {
        const payload = await requestJson<JobResponse>(`/jobs/${jobId}`);
        if (terminalStatuses.has(payload.status)) {
          return payload.status;
        }
      } catch (error) {
        // A dropped connection or a restarting API must not lose the job.
        if (error instanceof StudioHttpError && error.status < 500) {
          throw error;
        }
      }
      await new Promise((resolve) => window.setTimeout(resolve, intervalMs));
    }
  }

  /** Why a finished job failed, in words; empty when the API gave no reason. */
  async function loadJobFailureReason(jobId: string): Promise<string> {
    try {
      const payload = await requestJson<JobResponse>(`/jobs/${jobId}`);
      return payload.error_message ? friendlyError(payload.error_message, t) : "";
    } catch {
      return "";
    }
  }

  async function handleCancelLatestJob(): Promise<void> {
    if (unresolvedResumeJobId() || (imageRetakeLock.current && imageRetakeLock.current.jobId !== latestJob?.id)) return;
    if (!latestJob || latestJob.status === "cancel_requested" || terminalStatuses.has(latestJob.status)) {
      return;
    }

    const cancelEpoch = jobPresentationEpoch.current;
    setErrorMessage(null);
    setStatusMessage(t("中断しています…"));

    try {
      const payload = await requestJson<JobResponse>(`/jobs/${latestJob.id}/cancel`, {
        method: "POST",
      });
      if (cancelEpoch !== jobPresentationEpoch.current
        || (imageRetakeLock.current && imageRetakeLock.current.jobId !== payload.id)) return;
      startTransition(() => {
        setLatestJob(payload);
      });
      if (!terminalStatuses.has(payload.status)) {
        // Running jobs stop cooperatively; keep tracking until the worker
        // actually reaches a terminal state and releases its resources.
        setActiveJobId(payload.id);
        setStatusMessage(t("{status}…", { status: t(jobStatusLabel(payload.status)) }));
        return;
      }
      settleImageRetake(payload.id, payload.status === "failed" ? "failed" : "done");
      setActiveJobId(null);
      setIsSubmitting(false);
      setStatusMessage(
        payload.status === "cancelled"
          ? t("ジョブを中断しました。")
          : payload.status === "succeeded"
            ? t("生成が終わりました。")
            : payload.error_message
              ? friendlyError(payload.error_message, t)
              : t("ジョブは{status}になりました。", { status: t(jobStatusLabel(payload.status)) }),
      );
      await refreshStudio(payload.media_type);
      await loadProjects();
    } catch (error) {
      if (cancelEpoch === jobPresentationEpoch.current) {
        setErrorMessage(error instanceof Error ? error.message : t("ジョブを中断できませんでした。"));
      }
    }
  }

  async function handleSubmit(values: PromptFormSubmitValues): Promise<void> {
    if (unresolvedResumeJobId() || imageRetakeLock.current || generationStarting.current) return;
    const requestedModelAvailable = modelOptionsByMedia[values.mediaType].some(
      (model) => model.id === values.modelId && model.isAvailable,
    );
    if (readinessState !== "ready" || !requestedModelAvailable) {
      setStatusMessage(
        readinessState !== "ready"
          ? readinessCopy
          : t("選択中のモデルは利用できません。利用可能なモデルを選択してください。"),
      );
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(t("生成を受け付けています…"));
    setAssetMessage(null);
    generationStarting.current = true;

    try {
      const speech = values.mediaType === "audio" && isSpeechModel(values.modelId);
      const route = speech ? "speech" : values.mediaType;
      const created = await requestJson<CreateJobResponse>(`/generate/${route}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildGeneratePayload(values, selectedProjectId || null, { speech })),
      });

      setActiveJobId(created.job_id);
      cast("start");
      setStatusMessage(t("生成を受け付けました。順番に処理します。"));
      await loadJob(created.job_id);
    } catch (error) {
      setIsSubmitting(false);
      setErrorMessage(error instanceof Error ? error.message : t("生成を始められませんでした。"));
      setStatusMessage(null);
    } finally {
      generationStarting.current = false;
    }
  }

  async function handleCreateProject(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmedName = newProjectName.trim();
    if (!trimmedName) {
      setErrorMessage(t("プロジェクト名を入力してください。"));
      return;
    }

    setIsProjectBusy(true);
    setErrorMessage(null);
    setAssetMessage(null);

    try {
      const project = await requestJson<ProjectResponse>("/projects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: trimmedName,
          description: newProjectDescription.trim(),
        }),
      });
      startTransition(() => {
        setProjects((current) => [project, ...current.filter((item) => item.id !== project.id)]);
        setSelectedProjectId(project.id);
        setNewProjectName("");
        setNewProjectDescription("");
      });
      // Selecting the new project re-runs the gallery refresh effect with its
      // id; refreshing from here would still query with the previous project.
      setAssetMessage(t("プロジェクト「{name}」を作成しました。", { name: project.name }));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("プロジェクトを作成できませんでした。"));
    } finally {
      setIsProjectBusy(false);
    }
  }

  async function handleUpdateSelectedProject(): Promise<void> {
    if (!selectedProject) {
      return;
    }

    setIsProjectBusy(true);
    setErrorMessage(null);
    setAssetMessage(null);

    try {
      const project = await requestJson<ProjectResponse>(`/projects/${selectedProject.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          status: projectStatusDraft.trim() || "active",
          tags: projectTagsDraft
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean),
        }),
      });
      startTransition(() => {
        setProjects((current) =>
          current.map((item) => (item.id === project.id ? project : item)),
        );
      });
      setAssetMessage(t("プロジェクト「{name}」を更新しました。", { name: project.name }));
      await refreshStudio(mediaType);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("プロジェクトを更新できませんでした。"));
    } finally {
      setIsProjectBusy(false);
    }
  }

  async function handlePinSelectedAssetToProject(): Promise<void> {
    if (!selectedProject || !selectedAssetDetail) {
      return;
    }

    const pinnedAssetIds = Array.from(
      new Set([...selectedProject.pinned_asset_ids, selectedAssetDetail.asset_id]),
    );

    setIsProjectBusy(true);
    setErrorMessage(null);
    try {
      const project = await requestJson<ProjectResponse>(`/projects/${selectedProject.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ pinned_asset_ids: pinnedAssetIds }),
      });
      startTransition(() => {
        setProjects((current) =>
          current.map((item) => (item.id === project.id ? project : item)),
        );
      });
      setAssetMessage(t("「{name}」に固定しました。", { name: project.name }));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("成果物を固定できませんでした。"));
    } finally {
      setIsProjectBusy(false);
    }
  }

  async function handleFeedbackSubmit(values: FeedbackFormValues): Promise<boolean> {
    if (!selectedAssetDetail) {
      return false;
    }

    setIsFeedbackBusy(true);
    setErrorMessage(null);

    try {
      await requestJson<FeedbackResponse>("/feedback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          job_id: selectedAssetDetail.job_id,
          asset_id: selectedAssetDetail.asset_id,
          project_id: selectedAssetDetail.project_id,
          quality_rating: values.qualityRating,
          semantic_rating: values.semanticRating,
          creative_rating: values.creativeRating,
          reuse_intent: values.reuseIntent,
          export_ready: values.exportReady,
          issue_tags: values.issueTags,
          comments: values.comments,
          metadata: {
            source: "web-ui",
          },
        }),
      });
      setAssetMessage(t("評価を保存しました。"));
      await refreshStudio(toComposerMediaType(selectedAssetDetail.media_type), {
        preferredAssetId: selectedAssetDetail.asset_id,
      });
      return true;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("評価を保存できませんでした。"));
      return false;
    } finally {
      setIsFeedbackBusy(false);
    }
  }

  async function handleQuickReview(
    kind: "accept" | "revise" | "rerun" | "prepare",
    issueTags: QuickReviewIssueTag[] = [],
  ): Promise<boolean> {
    if (!selectedAssetDetail || ((unresolvedResumeJobId() || imageRetakeLock.current)
      && (kind === "revise" || kind === "rerun"))) {
      return false;
    }

    const reviewedAsset = selectedAssetDetail;
    const applicableIssueTags = issueTags.filter((tag) =>
      getQuickReviewIssueOptions(reviewedAsset.media_type).some((option) => option.id === tag),
    );
    setIsFeedbackBusy(true);
    setErrorMessage(null);
    try {
      await requestJson<FeedbackResponse>("/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: reviewedAsset.job_id,
          asset_id: reviewedAsset.asset_id,
          project_id: reviewedAsset.project_id,
          quality_rating: kind === "accept" ? 5 : 3,
          semantic_rating: kind === "accept" ? 5 : 3,
          creative_rating: kind === "accept" ? 5 : 3,
          reuse_intent: kind !== "accept",
          export_ready: kind === "accept",
          issue_tags: applicableIssueTags,
          comments: kind === "accept" ? t("採用") : kind === "rerun" ? t("作り直す") : t("少し直す"),
          metadata: kind === "prepare"
            ? { source: "quick-review", decision: "revise", next_step: "composer" }
            : { source: "quick-review", decision: kind },
        }),
      });
      if (kind === "accept") {
        setAssetMessage(t("採用として保存しました。書き出しまたはプロジェクトへの保存を続けられます。"));
        await refreshStudio(toComposerMediaType(reviewedAsset.media_type), {
          preferredAssetId: reviewedAsset.asset_id,
        });
        return true;
      }

      if (kind === "prepare") {
        loadAssetIntoComposer(reviewedAsset, applicableIssueTags, { openCreate: true });
        return true;
      }

      return await handleAssetReuse({
        action: kind === "rerun" ? "rerun" : "variation",
        issueTags: applicableIssueTags,
        sourceAsset: reviewedAsset,
        basis: "source-snapshot",
      });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("判定を保存できませんでした。"));
      return false;
    } finally {
      setIsFeedbackBusy(false);
    }
  }

  function loadSelectedAssetIntoComposer(): void {
    if (selectedAssetDetail) {
      loadAssetIntoComposer(selectedAssetDetail);
    }
  }

  function loadAssetIntoComposer(
    asset: GalleryAssetDetailResponse,
    issueTags: QuickReviewIssueTag[] = [],
    options: { openCreate?: boolean } = {},
  ): void {
    const nextDraft = createDraftFromRequestSnapshot(asset.request_snapshot);
    const composerMediaType = toComposerMediaType(asset.media_type);
    if (nextDraft.prompt !== undefined) {
      nextDraft.prompt = buildQuickReviewPrompt(nextDraft.prompt, issueTags);
    }
    // Keep view navigation and draft initialization in one React event batch.
    if (options.openCreate) {
      setView("create");
    }
    setDrafts((current) => ({
      ...current,
      [composerMediaType]: {
        ...defaultSubmitValues[composerMediaType],
        ...nextDraft,
      },
    }));
    setComposerAssetIds((current) => ({
      ...current,
      [composerMediaType]: asset.asset_id,
    }));
    setSelectedProjectId(asset.project_id ?? "");
    setMediaType(composerMediaType);
    setComposerRevision((current) => current + 1);
    setAssetMessage(issueTags.length > 0
      ? t("指摘を保存しました。モデルと設定を確認してから生成できます。")
      : t("入力欄に読み込みました。直してから生成すると別案として作ります。"));
  }

  async function handleAssetReuse(options: AssetReuseOptions = {}): Promise<boolean> {
    const sourceAsset = options.sourceAsset ?? selectedAssetDetail;
    if (!sourceAsset || unresolvedResumeJobId() || imageRetakeLock.current || generationStarting.current) {
      return false;
    }

    const {
      action = "variation",
      issueTags = [],
      basis = "composer",
    } = options;

    const sourceMediaType = toComposerMediaType(sourceAsset.media_type);
    const trackImageRetake = sourceMediaType === "image" && action === "rerun" && basis === "source-request";
    if (trackImageRetake) {
      // A job still being picked up after a reload owns the tracker too.
      if (activeJobId || jobToResume.current || isSubmitting || isAssetBusy) {
        setAssetMessage(t("処理中の生成が終わってから再試行してください。"));
        return false;
      }
      jobPresentationEpoch.current += 1;
      imageRetakeLock.current = { jobId: null };
      setImageRetake(null);
    }
    setIsAssetBusy(true);
    setErrorMessage(null);
    setAssetMessage(null);
    const useSourceSnapshot = basis === "source-snapshot";
    const sameSeed = options.sameSeed === true;
    const projectId = useSourceSnapshot || sameSeed
      ? sourceAsset.project_id
      : selectedProjectId || sourceAsset.project_id || null;
    let requestBody: Record<string, unknown>;
    if (basis === "source-request") {
      requestBody = { action, project_id: projectId, ...(sameSeed ? { seed_mode: "same" } : {}) };
    } else {
      const snapshotValues = mergeDraftWithDefaults(
        sourceMediaType,
        createDraftFromRequestSnapshot(sourceAsset.request_snapshot),
      );
      const sourceValues =
        useSourceSnapshot || mediaType !== sourceMediaType
          ? snapshotValues
          : mergeDraftWithDefaults(sourceMediaType, drafts[sourceMediaType]);
      const reuseValues = {
        ...sourceValues,
        prompt: buildQuickReviewPrompt(sourceValues.prompt, issueTags),
        seed: action === "rerun" ? null : sourceValues.seed,
      };
      requestBody = buildReusePayload(reuseValues, projectId, {
        action,
        speech: sourceMediaType === "audio" && isSpeechModel(reuseValues.modelId),
        params:
          issueTags.length > 0
            ? {
                review_issue_tags: issueTags,
                review_source: "quick-review",
              }
            : undefined,
      });
    }

    generationStarting.current = true;
    try {
      const payload = await requestJson<ReuseAssetResponse>(
        `/gallery/${sourceAsset.asset_id}/reuse`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(requestBody),
        },
      );

      setMediaType(sourceMediaType);
      setSelectedProjectId(payload.project_id ?? "");
      setIsSubmitting(true);
      setActiveJobId(payload.job_id);
      setStatusMessage(
        action === "rerun"
          ? sameSeed ? t("同じ設定での再試行を受け付けました。") : t("別テイクの生成を受け付けました。")
          : action === "melody"
            ? t("メロディ参照での生成を受け付けました。")
            : t("別案の生成を受け付けました。"),
      );
      if (trackImageRetake) {
        imageRetakeLock.current = { jobId: payload.job_id };
        setImageRetake({ assetId: sourceAsset.asset_id, jobId: payload.job_id, sameSeed, status: "pending" });
      } else setAssetMessage(
        action === "rerun"
          ? sameSeed ? t("保存されたシードと設定で再試行します。") : t("新しいシードで別テイクを作ります。")
          : action === "melody"
            ? t("選んだ成果物をメロディの参照に使います。")
          : t("判定を反映した別案を作ります。"),
      );
      await loadJob(payload.job_id);
      await loadProjects();
      return true;
    } catch (error) {
      if (trackImageRetake && imageRetakeLock.current?.jobId === null) imageRetakeLock.current = null;
      setErrorMessage(error instanceof Error ? error.message : t("選んだ成果物を再利用できませんでした。"));
      return false;
    } finally {
      generationStarting.current = false;
      setIsAssetBusy(false);
    }
  }

  async function handleAssetExport(): Promise<void> {
    if (!selectedAssetDetail) {
      return;
    }

    setIsAssetBusy(true);
    setErrorMessage(null);

    try {
      const payload = await requestJson<ExportAssetResponse>(
        `/gallery/${selectedAssetDetail.asset_id}/export`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ include_metadata: true }),
        },
      );
      setAssetMessage(t("書き出しました: {path}", { path: payload.export_path }));
      await refreshStudio(toComposerMediaType(selectedAssetDetail.media_type), {
        preferredAssetId: selectedAssetDetail.asset_id,
      });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t("選んだ成果物を書き出せませんでした。"));
    } finally {
      setIsAssetBusy(false);
    }
  }

  async function handleAssetProjectBinding(): Promise<void> {
    if (!selectedAssetDetail) {
      return;
    }

    setIsAssetBusy(true);
    setErrorMessage(null);

    try {
      const payload = await requestJson<GalleryAssetDetailResponse>(
        `/gallery/${selectedAssetDetail.asset_id}/project`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            project_id: selectedAssetProjectId || null,
          }),
        },
      );

      startTransition(() => {
        setSelectedAssetDetail(payload);
        setSelectedAssetId(payload.asset_id);
        setSelectedAssetProjectId(payload.project_id ?? "");
      });
      setSelectedProjectId(payload.project_id ?? "");
      setAssetMessage(
        payload.project_id
          ? t("成果物をプロジェクトに入れました。")
          : t("成果物をプロジェクトから外しました。"),
      );
      await refreshStudio(toComposerMediaType(payload.media_type), { preferredAssetId: payload.asset_id });
      await loadProjects();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : t("成果物のプロジェクトを変更できませんでした。"),
      );
    } finally {
      setIsAssetBusy(false);
    }
  }

  return (
    <div className="app-shell app-shell--studio">
      {themeFlair ? <CastOverlay cue={castCue} onDone={clearCast} /> : null}
      <aside className="studio-sidebar">
        <section className="section-card section-card--nav">
          <div className="sidebar-brand">
            <p className="eyebrow">Creative AI Studio</p>
            <h1>{t("ローカル制作スタジオ")}</h1>
          </div>
          <RankBadge finished={finishedCount} />
          <nav className="view-nav" aria-label={t("画面")}>
            {studioViews.map((option) => (
              <a
                key={option}
                href={viewHref(option)}
                className={`view-nav__item ${view === option ? "is-active" : ""}`}
                aria-current={view === option ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  setView(option);
                }}
              >
                <strong>{t(studioViewLabels[option])}</strong>
                <span className="view-nav__meta">{t(studioViewDescriptions[option])}</span>
              </a>
            ))}
          </nav>
        </section>
      </aside>

      <StudioNotices
        error={errorMessage}
        message={assetMessage}
        onDismissError={clearError}
        onDismissMessage={clearAssetMessage}
      />

      <main className="studio-main">
        <header className="studio-topbar">
          <div className="studio-topbar__identity">
            <h1>{t(studioViewLabels[view])}</h1>
            <p>{t(studioViewDescriptions[view])}</p>
          </div>
          <label className="field-group topbar-project">
            <span>{t("保存先")}</span>
            <select
              value={selectedProjectId}
              onChange={(event) => setSelectedProjectId(event.target.value)}
            >
              <option value="">{t("プロジェクトなし")}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {t("{name}（{count} 件）", { name: project.name, count: project.asset_count })}
                </option>
              ))}
            </select>
          </label>
        </header>

        {view === "create" ? (
          <>
            <div className="view-toolbar">
              <span className="view-toolbar__label" id="media-switch-label">{t("種類")}</span>
              <div className="mode-toggle media-switch" role="group" aria-labelledby="media-switch-label">
                {(["image", "audio", "video", "3d"] as MediaType[]).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`mode-toggle__button ${mediaType === option ? "is-active" : ""}`}
                    onClick={() => setMediaType(option)}
                    aria-pressed={mediaType === option}
                  >
                    {t(mediaKindLabels[option])}
                    {readinessByMedia[option] === "missing" ? (
                      <span className="media-switch__note">{t("準備が必要")}</span>
                    ) : hasOnlyPlaceholderModels(modelOptionsByMedia[option]) ? (
                      <span className="media-switch__note">{t("AI なし")}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>

            {readinessError ? <p className="error-banner" role="alert">{t(readinessError)}</p> : null}

            {readinessState === "models-unavailable" ? (
              <>
                <section className="section-card setup-callout" aria-labelledby="setup-callout-heading">
                  <p className="eyebrow">{t("準備が必要")}</p>
                  <h2 id="setup-callout-heading">
                    {t("{media}のモデルがまだ置かれていません", { media: t(mediaKindLabels[mediaType]) })}
                  </h2>
                  <p>
                    {t("{media}を作るには、モデルが 1 つ必要です。「ダウンロード…」を押すと、ここで取得して使えるようになります。", {
                      media: t(mediaKindLabels[mediaType]),
                    })}
                  </p>
                  <ModelInstallList
                    mediaType={mediaType}
                    models={activeModels}
                    onInstallLocalModel={handleInstallLocalModel}
                    downloadClient={apiDownloadClient}
                    onModelsChanged={(media) => {
                      void loadModels(media);
                    }}
                  />
                  <div className="setup-callout__actions">
                    {readyAlternatives.map((media) => (
                      <button
                        key={media}
                        type="button"
                        className="secondary-button"
                        onClick={() => setMediaType(media)}
                      >
                        {t("{media}をつくる", { media: t(mediaKindLabels[media]) })}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => setView("setup")}
                    >
                      {t("準備画面で詳しく見る")}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        void handleReadinessRetry();
                      }}
                      disabled={activeModelLoadState === "loading"}
                    >
                      {t("再確認")}
                    </button>
                  </div>
                </section>
              </>
            ) : (
              <>
                {readinessState !== "ready" ? (
                  <p
                    className="readiness-banner is-warning"
                    role="status"
                    aria-live="polite"
                  >
                    <span className="readiness-banner__copy">
                      <strong>
                        {readinessState === "offline"
                          ? t("接続できません")
                          : readinessState === "models-error"
                            ? t("モデルを確認できません")
                            : t("準備状況を確認中")}
                      </strong>
                      <span>{readinessCopy}</span>
                      {readinessState === "offline" && backendInfo ? (
                        <span className="readiness-banner__endpoint">
                          {lastHealthCheckAt
                            ? t("接続先 {url} ・ 最終確認 {time}", {
                                url: formatBackendEndpoint(backendInfo),
                                time: formatCheckedAt(lastHealthCheckAt, locale),
                              })
                            : t("接続先 {url}", { url: formatBackendEndpoint(backendInfo) })}
                        </span>
                      ) : null}
                    </span>
                    <span className="readiness-banner__actions">
                      <button
                        type="button"
                        className="secondary-button readiness-banner__retry"
                        onClick={() => {
                          void handleReadinessRetry();
                        }}
                        disabled={activeModelLoadState === "loading"}
                      >
                        {t("再試行")}
                      </button>
                      {readinessState === "offline" ? (
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => setView("setup")}
                        >
                          {isDesktopRuntime ? t("接続先を設定") : t("接続先を見る")}
                        </button>
                      ) : null}
                    </span>
                  </p>
                ) : null}

                <section className="section-card section-card--stage">
                  <div className="section-card__header">
                    <div>
                      <p className="eyebrow">{t("かんたん作成")}</p>
                      <h2>{t("{media}を作る", { media: t(mediaKindLabels[mediaType]) })}</h2>
                    </div>
                  </div>
                  {mediaType === "video" && activeModels.some(
                    (model) => model.id === learnedVideoSetup.id && !model.isAvailable,
                  ) ? (
                    <div className="preset-row">
                      <button type="button" className="secondary-button" onClick={() => setView("setup")}>
                        {t("ローカルAI動画を準備")}
                      </button>
                    </div>
                  ) : null}
                  <PromptForm
                    key={`${mediaType}:${composerRevision}`}
                    formId="studio-prompt-form"
                    mediaType={mediaType}
                    modelOptions={activeModels}
                    loraOptions={mediaType === "image" ? loraOptions : []}
                    initialValues={drafts[mediaType]}
                    submitLabel={isSubmitting ? t("生成中...") : t("生成する")}
                    canSubmit={!isResumingJob && !isSubmitting && generationGateMessage === null}
                    statusMessage={generationGateMessage ?? statusMessage}
                    onDraftChange={handleDraftChange}
                    resultLink={
                      latestJob
                        ? {
                            label:
                              terminalStatuses.has(latestJob.status)
                                ? t("結果を見る")
                                : t("進み具合を見る"),
                            onClick: () =>
                              document
                                .getElementById("latest-job")
                                ?.scrollIntoView?.({ block: "start" }),
                          }
                        : undefined
                    }
                    onSubmit={(values) => {
                      void handleSubmit(values);
                    }}
                  />
                </section>
              </>
            )}

            <LatestJobPanel
              latestJob={latestJob}
              placeholderNote={latestJobPlaceholderNote}
              onCancel={handleCancelLatestJob}
              jobAssets={
                latestJob
                  ? galleryItems.filter((item) => item.job_id === latestJob.id)
                  : []
              }
              selectedAssetId={selectedAssetId}
              onSelectAsset={(assetId) => {
                void loadAssetDetail(assetId);
              }}
            />

            <section className="section-card" id="selected-asset">
              <div className="section-card__header">
                <div>
                  <p className="eyebrow">{t("選んだ成果物")}</p>
                  <h2>{t("判定・再利用・書き出し")}</h2>
                </div>
                {selectedRetakeNotice ? (
                  <p className="section-footnote" role={selectedImageRetake && selectedImageRetake.status !== "pending" ? "alert" : undefined}>
                    {selectedRetakeNotice}
                  </p>
                ) : null}
              </div>
              {selectedAssetDetail ? (
                <AssetDetailPanel
                  key={selectedAssetDetail.asset_id}
                  detail={selectedAssetDetail}
                  projects={projects}
                  assetProjectId={selectedAssetProjectId}
                  onAssetProjectIdChange={setSelectedAssetProjectId}
                  isAssetBusy={isAssetBusy}
                  generationBlockedReason={isResumingJob || imageRetake?.status === "pending"
                    ? t("処理中の生成が終わってから再試行してください。")
                    : undefined}
                  isFeedbackBusy={isFeedbackBusy}
                  onOpenQuickReview={() => setErrorMessage(null)}
                  onQuickReview={handleQuickReview}
                  onReuse={() => {
                    void handleAssetReuse({ action: "rerun", basis: "source-request", sameSeed: true });
                  }}
                  onNewTake={() => {
                    void handleAssetReuse({ action: "rerun", basis: "source-request" });
                  }}
                  onEditedTake={
                    composerAssetIds[toComposerMediaType(selectedAssetDetail.media_type)] ===
                    selectedAssetDetail.asset_id
                      ? () => { void handleAssetReuse({ basis: "composer" }); }
                      : undefined
                  }
                  canConditionMelody={canConditionMelody}
                  melodyConditioningMessage={melodyConditioningMessage}
                  onConditionMelody={() => {
                    void handleAssetReuse({ action: "melody" });
                  }}
                  onLoadIntoComposer={loadSelectedAssetIntoComposer}
                  onExport={() => {
                    void handleAssetExport();
                  }}
                  onBindProject={() => {
                    void handleAssetProjectBinding();
                  }}
                  onSubmitFeedback={handleFeedbackSubmit}
                />
              ) : (
                <div className="empty-stage">
                  <div>
                    <h3>{t("まだ選ばれていません")}</h3>
                    <p>{t("生成が終わるとここに結果が出ます。過去の成果物はライブラリから選べます。")}</p>
                  </div>
                </div>
              )}
            </section>

            <p className="view-footer-link">
              <a
                href={viewHref("library")}
                onClick={(event) => {
                  event.preventDefault();
                  setView("library");
                }}
              >
                {t("ライブラリで{media}の一覧を見る", { media: t(mediaKindLabels[mediaType]) })}
              </a>
            </p>
          </>
        ) : null}

        {view === "library" ? (
          <>
            <div className="view-toolbar">
              <span className="view-toolbar__label" id="library-media-label">{t("種類")}</span>
              <div className="mode-toggle media-switch" role="group" aria-labelledby="library-media-label">
                {(["image", "audio", "video", "3d"] as MediaType[]).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`mode-toggle__button ${mediaType === option ? "is-active" : ""}`}
                    onClick={() => setMediaType(option)}
                    aria-pressed={mediaType === option}
                  >
                    {t(mediaKindLabels[option])}
                  </button>
                ))}
              </div>
            </div>

            <GalleryBrowser
              mediaLabel={mediaTypeLabels[mediaType]}
              key={JSON.stringify([mediaType, selectedProjectId])}
              media={mediaType}
              projectId={selectedProjectId}
              recent={galleryItems}
              onSaved={item => setSelectedAssetDetail(detail =>
                detail?.asset_id === item.asset_id ? { ...detail, tags: item.tags ?? [] } : detail
              )}
              projectName={selectedProject?.name ?? null}
              selectedAssetId={selectedAssetId}
              onSelect={(assetId) => {
                void loadAssetDetail(assetId).then(() => {
                  document.getElementById("selected-asset")?.scrollIntoView?.({ block: "start" });
                });
              }}
              disabled={isAssetBusy || isFeedbackBusy}
            />

            <section className="section-card" id="selected-asset">
              <div className="section-card__header">
                <div>
                  <p className="eyebrow">{t("選んだ成果物")}</p>
                  <h2>{t("判定・再利用・書き出し")}</h2>
                </div>
                {selectedRetakeNotice ? (
                  <p className="section-footnote" role={selectedImageRetake && selectedImageRetake.status !== "pending" ? "alert" : undefined}>
                    {selectedRetakeNotice}
                  </p>
                ) : null}
              </div>
              {selectedAssetDetail ? (
                <AssetDetailPanel
                  key={selectedAssetDetail.asset_id}
                  detail={selectedAssetDetail}
                  projects={projects}
                  assetProjectId={selectedAssetProjectId}
                  onAssetProjectIdChange={setSelectedAssetProjectId}
                  isAssetBusy={isAssetBusy}
                  generationBlockedReason={isResumingJob || imageRetake?.status === "pending"
                    ? t("処理中の生成が終わってから再試行してください。")
                    : undefined}
                  isFeedbackBusy={isFeedbackBusy}
                  onOpenQuickReview={() => setErrorMessage(null)}
                  onQuickReview={handleQuickReview}
                  onReuse={() => {
                    void handleAssetReuse({ action: "rerun", basis: "source-request", sameSeed: true });
                  }}
                  onNewTake={() => {
                    void handleAssetReuse({ action: "rerun", basis: "source-request" });
                  }}
                  onEditedTake={
                    composerAssetIds[toComposerMediaType(selectedAssetDetail.media_type)] ===
                    selectedAssetDetail.asset_id
                      ? () => { void handleAssetReuse({ basis: "composer" }); }
                      : undefined
                  }
                  canConditionMelody={canConditionMelody}
                  melodyConditioningMessage={melodyConditioningMessage}
                  onConditionMelody={() => {
                    void handleAssetReuse({ action: "melody" });
                  }}
                  onLoadIntoComposer={loadSelectedAssetIntoComposer}
                  onExport={() => {
                    void handleAssetExport();
                  }}
                  onBindProject={() => {
                    void handleAssetProjectBinding();
                  }}
                  onSubmitFeedback={handleFeedbackSubmit}
                />
              ) : (
                <div className="empty-stage">
                  <div>
                    <h3>{t("まだ選ばれていません")}</h3>
                    <p>{t("生成が終わるとここに結果が出ます。過去の成果物はライブラリから選べます。")}</p>
                  </div>
                </div>
              )}
            </section>
          </>
        ) : null}

        {view === "story" ? (
          <>
            <StoryPanel
              modelId=""
              writesFromTemplate={storyWritesFromTemplate}
              projectId={selectedProjectId}
              awaitJob={awaitJobCompletion}
              jobFailureReason={loadJobFailureReason}
              initialStoryId={storySync.storyId}
              onStoryUpdated={handleStoryUpdated}
              refreshRevision={timelineRevision}
              onAssetSaved={() => {
                setSavedAssetRevision((revision) => revision + 1);
                void loadProjects();
              }}
              // Empty ids let the API pick each media type's default model, so a
              // scene can be filled without first choosing models by hand.
              sceneModelIds={{ visual: "", narration: "", music: "" }}
              onGenerateSceneImage={(scene) => {
                setView("create");
                startTransition(() => {
                  loadDraftIntoComposer("image", {
                    prompt: scene.image_prompt,
                    negativePrompt: scene.image_negative,
                    imageBriefSubject: scene.heading,
                  });
                });
                setStatusMessage(
                  t("シーン「{name}」を入力欄に読み込みました。", { name: scene.heading || scene.id }),
                );
              }}
              onGenerateSceneNarration={(scene) => {
                setView("create");
                const speechModel = modelOptionsByMedia.audio.find(
                  (model) => model.isAvailable && model.taskType === "text-to-speech",
                );
                startTransition(() => {
                  loadDraftIntoComposer("audio", {
                    ...(speechModel ? { modelId: speechModel.id } : {}),
                    prompt: scene.narration,
                    mood: scene.bgm_mood,
                  });
                });
                setStatusMessage(
                  t("シーン「{name}」のナレーションを音声の入力欄に読み込みました。", { name: scene.heading || scene.id }),
                );
              }}
            />

            <AssemblyTimelinePanel
              projectId={selectedProjectId}
              follow={storySync}
              onSceneAssetsChanged={() => {
                setTimelineRevision((revision) => revision + 1);
                setSavedAssetRevision((revision) => revision + 1);
              }}
            />
          </>
        ) : null}

        {view === "compare" ? (
          <MatrixPanel
            modelId=""
            projectId={selectedProjectId}
            missingMedia={{
              image: readinessByMedia.image === "missing",
              audio: readinessByMedia.audio === "missing",
              video: readinessByMedia.video === "missing",
            }}
            onOpenSetup={() => setView("setup")}
            onInspectItem={(item) => {
              if (item.job_id && !unresolvedResumeJobId() && !imageRetakeLock.current) {
                setView("create");
                void loadJob(item.job_id);
              }
            }}
          />
        ) : null}

        {view === "setup" ? (
          <>
            <BackendConnectionPanel
              info={backendInfo}
              apiReachable={apiReachable}
              lastCheckedAt={lastHealthCheckAt}
              isRetrying={Object.values(modelLoadState).includes("loading")}
              onRetry={() => {
                void handleReadinessRetry();
              }}
              onSaved={(info) => {
                void handleBackendSaved(info);
              }}
            />
            <SetupPanel
              modelsByMedia={modelOptionsByMedia}
              readinessByMedia={readinessByMedia}
              metrics={metrics}
              galleryStats={galleryStats}
              onRetry={() => {
                void handleReadinessRetry();
              }}
              apiReachable={apiReachable}
              onUseVideoModel={() => {
                const model = modelOptionsByMedia.video.find(
                  (option) => option.id === learnedVideoSetup.id && option.isAvailable,
                );
                if (!model || readinessByMedia.video !== "ready" || !apiReachable) {
                  return;
                }
                const params = model.defaultParams;
                loadDraftIntoComposer("video", {
                  modelId: model.id,
                  outputFormat: typeof params.output_format === "string" ? params.output_format : "mp4",
                  width: typeof params.width === "number" ? params.width : 720,
                  height: typeof params.height === "number" ? params.height : 480,
                });
                setView("create");
              }}
              isRetrying={Object.values(modelLoadState).includes("loading")}
              onInstallLocalModel={handleInstallLocalModel}
              downloadClient={apiDownloadClient}
              onUseModel={(media, model) => {
                const { width, height, steps, guidance_scale: guidance } = model.defaultParams;
                loadDraftIntoComposer(media, {
                  modelId: model.id,
                  ...(typeof width === "number" ? { width } : {}),
                  ...(typeof height === "number" ? { height } : {}),
                  ...(typeof steps === "number" ? { steps } : {}),
                  ...(typeof guidance === "number" ? { guidanceScale: guidance } : {}),
                });
                setView("create");
              }}
              onModelsChanged={(media) => {
                void loadModels(media);
              }}
            />

            <section className="section-card section-card--projects">
              <div className="section-card__header">
                <div>
                  <p className="eyebrow">{t("保存先")}</p>
                  <h2>{t("プロジェクト")}</h2>
                </div>
              </div>
              <p className="section-footnote">
                {projects.length > 0
                  ? t("{count} 件のプロジェクトがあります。生成の保存先は画面上部で選べます。", { count: projects.length })
                  : t("プロジェクトを作ると、生成した成果物をまとめて管理できます。")}
              </p>
              <details className="project-disclosure">
                <summary>{t("新しいプロジェクト")}</summary>
                <form className="project-create-form" onSubmit={(event) => void handleCreateProject(event)}>
                  <label className="field-group field-group--full">
                    <span>{t("プロジェクト名")}</span>
                    <input
                      type="text"
                      value={newProjectName}
                      onChange={(event) => setNewProjectName(event.target.value)}
                      placeholder={t("例: 春のキャンペーン")}
                      disabled={isProjectBusy}
                    />
                  </label>
                  <label className="field-group field-group--full">
                    <span>{t("メモ")}</span>
                    <textarea
                      rows={3}
                      value={newProjectDescription}
                      onChange={(event) => setNewProjectDescription(event.target.value)}
                      placeholder={t("任意")}
                      disabled={isProjectBusy}
                    />
                  </label>
                  <button
                    type="submit"
                    className="secondary-button secondary-button--block"
                    disabled={isProjectBusy || !newProjectName.trim()}
                  >
                    {isProjectBusy ? t("作成中...") : t("作成して保存先にする")}
                  </button>
                </form>
              </details>
              {selectedProject ? (
                <div className="form-section">
                  <div className="form-section__header">
                    <div>
                      <p className="eyebrow">{t("選択中のプロジェクト")}</p>
                      <h3>{selectedProject.name}</h3>
                    </div>
                  </div>
                  <label className="field-group field-group--full">
                    <span>{t("状態")}</span>
                    <input
                      type="text"
                      value={projectStatusDraft}
                      onChange={(event) => setProjectStatusDraft(event.target.value)}
                      disabled={isProjectBusy}
                    />
                  </label>
                  <label className="field-group field-group--full">
                    <span>{t("タグ")}</span>
                    <input
                      type="text"
                      value={projectTagsDraft}
                      onChange={(event) => setProjectTagsDraft(event.target.value)}
                      placeholder={t("例: 下書き, 確認中, 納品")}
                      disabled={isProjectBusy}
                    />
                  </label>
                  <div className="asset-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        void handleUpdateSelectedProject();
                      }}
                      disabled={isProjectBusy}
                    >
                      {t("更新する")}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        void handlePinSelectedAssetToProject();
                      }}
                      disabled={
                        isProjectBusy ||
                        !selectedAssetDetail ||
                        selectedAssetDetail.project_id !== selectedProject.id ||
                        selectedProject.pinned_asset_ids.includes(selectedAssetDetail.asset_id)
                      }
                    >
                      {t("選択中の成果物を固定")}
                    </button>
                  </div>
                  <p className="section-footnote">
                    {t("固定した成果物 {count} 件・状態 {status}", {
                      count: selectedProject.pinned_asset_ids.length,
                      status: selectedProject.status,
                    })}
                  </p>
                </div>
              ) : null}
            </section>

            <section className="section-card" aria-labelledby="setup-display-heading">
              <div className="section-card__header">
                <div>
                  <p className="eyebrow">{t("表示")}</p>
                  <h2 id="setup-display-heading">{t("画面のテーマ")}</h2>
                </div>
              </div>
              <div className="theme-picker" role="group" aria-label={t("画面のテーマ")}>
                {palettes.map((palette) => (
                  <button
                    key={palette.id}
                    type="button"
                    className={`theme-option ${themeMode === palette.id ? "is-active" : ""}`}
                    onClick={() => setThemeMode(palette.id)}
                    aria-pressed={themeMode === palette.id}
                  >
                    <span className={`theme-swatch theme-swatch--${palette.id}`} aria-hidden="true" />
                    <span className="theme-option__name">{t(palette.name)}</span>
                    <span className="theme-option__meta">{t(palette.keywords)}</span>
                  </button>
                ))}
              </div>
              <div className="theme-plain">
                <span className="theme-plain__label" id="theme-plain-label">
                  {t("演出なしの標準表示")}
                </span>
                <div className="mode-toggle" role="group" aria-labelledby="theme-plain-label">
                  {(["light", "dark"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      className={`mode-toggle__button ${themeMode === option ? "is-active" : ""}`}
                      onClick={() => setThemeMode(option)}
                      aria-pressed={themeMode === option}
                    >
                      {option === "light" ? t("ライト") : t("ダーク")}
                    </button>
                  ))}
                </div>
              </div>
              <p className="section-footnote">
                {t("色付きのテーマは生成の開始と完了に演出が入ります。端末で動きを減らす設定にしていると演出は出ません。")}
              </p>
            </section>

            <section className="section-card" aria-labelledby="setup-language-heading">
              <div className="section-card__header">
                <div>
                  <p className="eyebrow">{t("表示")}</p>
                  <h2 id="setup-language-heading">{t("言語")}</h2>
                </div>
                <div className="mode-toggle" role="group" aria-label={t("言語")}>
                  {supportedLocales.map((option) => (
                    <button
                      key={option}
                      type="button"
                      lang={option}
                      className={`mode-toggle__button ${locale === option ? "is-active" : ""}`}
                      onClick={() => setLocale(option)}
                      aria-pressed={locale === option}
                    >
                      {localeLabels[option]}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}

export default App;
