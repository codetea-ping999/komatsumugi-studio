import type { MediaType, ModelOption } from "./PromptForm";
import { ModelInstallCard } from "./ModelInstallCard";
import type {
  LocalModelInstallOptions,
  LocalModelInstallOutcome,
  LocalModelInstallPhase,
} from "./promptFormTypes";
import { getInstallGuide, learnedVideoSetup } from "../lib/modelInstallGuide";
import {
  formatPercent,
  formatScore,
  type GalleryStatsResponse,
  type MetricsSummaryResponse,
} from "../studio";
import { mediaKindLabels, type MediaReadiness } from "../lib/mediaReadiness";
import {
  hasOnlyPlaceholderModels,
  isPlaceholderModel,
  placeholderNote,
} from "../lib/placeholderModels";
import { useT } from "../i18n";
import { useModelDownloads } from "../hooks/useModelDownloads";
import { cardDownload, recommendedModelId, suggestedFirst } from "../lib/modelCards";
import type { ModelDownloadClient } from "../lib/modelDownloads";

type SetupPanelProps = {
  modelsByMedia: Record<MediaType, ModelOption[]>;
  readinessByMedia: Record<MediaType, MediaReadiness>;
  metrics: MetricsSummaryResponse | null;
  galleryStats: GalleryStatsResponse | null;
  apiReachable: boolean | null;
  onRetry: () => void;
  onUseVideoModel: () => void;
  isRetrying: boolean;
  onInstallLocalModel?: (
    media: MediaType,
    modelId: string,
    options?: LocalModelInstallOptions,
    onPhase?: (phase: LocalModelInstallPhase) => void,
  ) => Promise<LocalModelInstallOutcome>;
  /** Licence-gated downloads; without it the cards only offer placing a folder. */
  downloadClient?: ModelDownloadClient;
  /** Reload one media type's models after a download placed new files. */
  onModelsChanged?: (media: MediaType) => void;
  /** Open the create screen with a model that has just become usable. */
  onUseModel?: (media: MediaType, model: ModelOption) => void;
};

const setupOrder: MediaType[] = ["video", "image", "audio", "3d"];

const readinessText: Record<MediaReadiness, string> = {
  loading: "確認中",
  ready: "使える",
  missing: "準備が必要",
  error: "確認できません",
};

const readinessMark: Record<MediaReadiness, string> = {
  loading: "…",
  ready: "●",
  missing: "○",
  error: "!",
};

/**
 * One place that answers "what can this machine make right now?" and, for
 * anything missing, where its model goes. The create screen links here
 * instead of repeating file lists inside the composer.
 */
export function SetupPanel({
  modelsByMedia,
  readinessByMedia,
  metrics,
  galleryStats,
  apiReachable,
  onRetry,
  onUseVideoModel,
  isRetrying,
  onInstallLocalModel,
  downloadClient,
  onModelsChanged,
  onUseModel,
}: SetupPanelProps) {
  const t = useT();
  const downloads = useModelDownloads(downloadClient, (job) => {
    if (job.status === "done") {
      onModelsChanged?.(job.mediaType);
    }
  });
  const cardFor = (media: MediaType, model: ModelOption, recommended = false) => (
    <ModelInstallCard
      key={model.id}
      model={model}
      recommended={recommended}
      guide={getInstallGuide(media, model)}
      onInstallLocalModel={
        onInstallLocalModel
          ? (modelId, options, onPhase) => onInstallLocalModel(media, modelId, options, onPhase)
          : undefined
      }
      onUse={onUseModel && model.isAvailable ? () => onUseModel(media, model) : undefined}
      download={downloadClient ? cardDownload(downloads, media, model.id) : undefined}
    />
  );
  // A model stays listed after its download finishes, so the result stays readable.
  const needsCard = (model: ModelOption) => !model.isAvailable || model.id in downloads.jobsByModel;
  const learnedVideo = modelsByMedia.video.find((model) => model.id === learnedVideoSetup.id);
  const canUseLearnedVideo = Boolean(
    learnedVideo?.isAvailable && readinessByMedia.video === "ready" && apiReachable && !isRetrying,
  );
  return (
    <>
      <section className="section-card" aria-labelledby="setup-models-heading">
        <div className="section-card__header">
          <div>
            <p className="eyebrow">{t("モデル")}</p>
            <h2 id="setup-models-heading">{t("AI を用意する")}</h2>
            <p>
              {t("モデルを入れると、その種類を AI で作れます。モデルなしで作れるのは、文章のひな形、絵コンテ、基本の立体だけです。")}
            </p>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={onRetry}
            disabled={isRetrying}
          >
            {isRetrying ? t("確認中...") : t("再確認")}
          </button>
        </div>
        <ul className="setup-list">
          {setupOrder.map((media) => {
            const readiness = readinessByMedia[media];
            const models = modelsByMedia[media];
            const available = models.filter((model) => model.isAvailable);
            const placeholderOnly = readiness === "ready" && hasOnlyPlaceholderModels(models);
            const recommendedId = recommendedModelId(models);
            const missing = suggestedFirst(
              models.filter((model) => needsCard(model) && model !== learnedVideo),
              recommendedId,
            );
            // One clear first step; the rest stay one click away. Without a
            // suggestion and nothing usable, every way forward is shown.
            const shown = missing.filter(
              (model) =>
                model.id === recommendedId || (recommendedId === null && readiness === "missing"),
            );
            const others = missing.filter((model) => !shown.includes(model));
            // Configured means "an engine you start yourself": it is only usable
            // while that engine runs, which nothing checks ahead of time.
            const needsEngine =
              readiness === "ready" &&
              !placeholderOnly &&
              available.every((model) => model.runtimeStatus === "configured");
            return (
              <li key={media} className="setup-row">
                <div className="setup-row__head">
                  <strong>{t(mediaKindLabels[media])}</strong>
                  <span
                    className={`setup-status setup-status--${placeholderOnly ? "missing" : readiness}`}
                  >
                    <span aria-hidden="true">
                      {placeholderOnly
                        ? readinessMark.missing
                        : needsEngine
                          ? "▲"
                          : readinessMark[readiness]}
                    </span>{" "}
                    {placeholderOnly
                      ? t("AI なし（仮の出力のみ）")
                      : needsEngine
                        ? t("起動が必要")
                        : t(readinessText[readiness])}
                  </span>
                  <span className="setup-row__summary">
                    {readiness === "ready"
                      ? available.map((model) => model.displayName).join(t("、"))
                      : readiness === "missing"
                        ? models.length > 0
                          ? ""
                          : t("モデルが登録されていません")
                        : readiness === "error"
                          ? t("モデル一覧を読み込めませんでした")
                          : ""}
                  </span>
                </div>
                {readiness === "ready" && available.some(isPlaceholderModel) ? (
                  <p className="section-footnote">
                    {/* The row already names it when it is the only one. */}
                    {placeholderOnly
                      ? null
                      : `${available
                          .filter(isPlaceholderModel)
                          .map((model) => model.displayName)
                          .join(t("、"))}: `}
                    {t(placeholderNote(media))}
                  </p>
                ) : null}
                {shown.length > 0 ? (
                  <ul className="setup-missing">
                    {shown.map((model) => cardFor(media, model, model.id === recommendedId))}
                  </ul>
                ) : null}
                {others.length > 0 ? (
                  <details
                    className="setup-row__details"
                    open={others.some((model) => model.id in downloads.jobsByModel) || undefined}
                  >
                    <summary>{t("ほかのモデルを見る（{count} 件）", { count: others.length })}</summary>
                    <ul className="setup-missing">
                      {others.map((model) => cardFor(media, model))}
                    </ul>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
      {learnedVideo ? (
        <section className="section-card" aria-labelledby="setup-learned-video-heading">
          <div className="section-card__header">
            <div>
              <p className="eyebrow">{t("動画")}</p>
              <h2 id="setup-learned-video-heading">{t("ローカルAI動画の準備")}</h2>
              <p>{t("CogVideoX-2Bは文章から動画を作る試験機能です。絵コンテや写真からの動画とは別です。")}</p>
            </div>
            <span className={`setup-status setup-status--${canUseLearnedVideo ? "ready" : "missing"}`}>
              {canUseLearnedVideo
                ? t("使える")
                : isRetrying || readinessByMedia.video === "loading"
                  ? t("確認中")
                  : !apiReachable || readinessByMedia.video === "error"
                    ? t("確認できません")
                    : t("準備が必要")}
            </span>
          </div>
          {needsCard(learnedVideo) ? (
            <ul className="setup-missing">{cardFor("video", learnedVideo)}</ul>
          ) : null}
          <div className="preset-row">
            {canUseLearnedVideo ? (
              <button type="button" className="primary-button" onClick={onUseVideoModel}>
                {t("CogVideoX-2Bで作成画面へ")}
              </button>
            ) : (
              <button type="button" className="secondary-button" onClick={onRetry} disabled={isRetrying}>
                {isRetrying ? t("確認中...") : t("動画モデルを再確認")}
              </button>
            )}
          </div>
        </section>
      ) : null}

      <section className="section-card" aria-labelledby="setup-usage-heading">
        <div className="section-card__header">
          <div>
            <p className="eyebrow">{t("利用実績")}</p>
            <h2 id="setup-usage-heading">{t("これまでの生成")}</h2>
          </div>
        </div>
        <dl className="setup-stats">
          <div>
            <dt>{t("生成した数")}</dt>
            <dd>{metrics?.total_jobs ?? 0}</dd>
          </div>
          <div>
            <dt>{t("成功率")}</dt>
            <dd>{formatPercent(metrics?.success_rate)}</dd>
          </div>
          <div>
            <dt>{t("保存した成果物")}</dt>
            <dd>{galleryStats?.total_items ?? 0}</dd>
          </div>
          <div>
            <dt>{t("再利用した回数")}</dt>
            <dd>{galleryStats?.total_reuse_count ?? 0}</dd>
          </div>
          <div>
            <dt>{t("書き出した回数")}</dt>
            <dd>{galleryStats?.total_export_count ?? 0}</dd>
          </div>
          <div>
            <dt>{t("平均品質スコア")}</dt>
            <dd>{formatScore(metrics?.average_quality_score)}</dd>
          </div>
        </dl>
      </section>
    </>
  );
}

export default SetupPanel;
