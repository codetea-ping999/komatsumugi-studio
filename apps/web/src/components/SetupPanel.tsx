import type { MediaType, ModelOption } from "./PromptForm";
import { getInstallGuide, learnedVideoSetup } from "../lib/modelInstallGuide";
import {
  formatPercent,
  formatScore,
  type GalleryStatsResponse,
  type MetricsSummaryResponse,
} from "../studio";
import { mediaKindLabels, type MediaReadiness } from "../lib/mediaReadiness";
import { useT } from "../i18n";

type SetupPanelProps = {
  modelsByMedia: Record<MediaType, ModelOption[]>;
  readinessByMedia: Record<MediaType, MediaReadiness>;
  metrics: MetricsSummaryResponse | null;
  galleryStats: GalleryStatsResponse | null;
  apiReachable: boolean | null;
  onRetry: () => void;
  onUseVideoModel: () => void;
  isRetrying: boolean;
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
}: SetupPanelProps) {
  const t = useT();
  const learnedVideo = modelsByMedia.video.find((model) => model.id === learnedVideoSetup.id);
  const canUseLearnedVideo = Boolean(
    learnedVideo?.isAvailable && readinessByMedia.video === "ready" && apiReachable && !isRetrying,
  );
  return (
    <>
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
          <dl className="setup-stats">
            <div><dt>{t("取得サイズの目安")}</dt><dd>{t("約 {size} GiB", { size: learnedVideoSetup.sizeGiB })}</dd></div>
            <div><dt>{t("既定の配置先")}</dt><dd><code>{learnedVideoSetup.directory}</code></dd></div>
            <div><dt>{t("利用条件")}</dt><dd><a href={learnedVideoSetup.licenseUrl} target="_blank" rel="noreferrer">Apache-2.0</a></dd></div>
          </dl>
          {!canUseLearnedVideo ? (
            <p className="section-footnote">{t("公式配布元で取得するか、手元にあるDiffusers形式の一式を配置してから「再確認」を押してください。この画面はダウンロードを自動で始めません。")}</p>
          ) : null}
          <div className="preset-row">
            {canUseLearnedVideo ? (
              <button type="button" className="primary-button" onClick={onUseVideoModel}>
                {t("CogVideoX-2Bで作成画面へ")}
              </button>
            ) : (
              <>
                <a className="secondary-button" href={learnedVideoSetup.url} target="_blank" rel="noreferrer">
                  {t("公式配布元を開く")}
                </a>
                <button type="button" className="secondary-button" onClick={onRetry} disabled={isRetrying}>
                  {isRetrying ? t("確認中...") : t("動画モデルを再確認")}
                </button>
              </>
            )}
          </div>
          {!learnedVideo.isAvailable && learnedVideo.availabilityMessage ? (
            <p className="setup-missing__files">{learnedVideo.availabilityMessage}</p>
          ) : null}
        </section>
      ) : null}
      <section className="section-card" aria-labelledby="setup-models-heading">
        <div className="section-card__header">
          <div>
            <p className="eyebrow">{t("モデル")}</p>
            <h2 id="setup-models-heading">{t("この端末で使えるもの")}</h2>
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
            const missing = models.filter((model) => !model.isAvailable && model !== learnedVideo);
            return (
              <li key={media} className="setup-row">
                <div className="setup-row__head">
                  <strong>{t(mediaKindLabels[media])}</strong>
                  <span className={`setup-status setup-status--${readiness}`}>
                    <span aria-hidden="true">{readinessMark[readiness]}</span>{" "}
                    {t(readinessText[readiness])}
                  </span>
                  <span className="setup-row__summary">
                    {readiness === "ready"
                      ? available.map((model) => model.displayName).join(t("、"))
                      : readiness === "missing"
                        ? models.length > 0
                          ? t("{count} 件のモデルがすべて未配置です", { count: models.length })
                          : t("モデルが登録されていません")
                        : readiness === "error"
                          ? t("モデル一覧を読み込めませんでした")
                          : ""}
                  </span>
                </div>
                {missing.length > 0 ? (
                  <details className="setup-row__details">
                    <summary>
                      {t("未配置のモデル {count} 件と配置先", { count: missing.length })}
                    </summary>
                    <ul className="setup-missing">
                      {missing.map((model) => {
                        const guide = getInstallGuide(media, model);
                        return (
                          <li key={model.id}>
                            <div>
                              <strong>{model.displayName}</strong>
                              {guide ? <p>{t(guide.note)}</p> : null}
                              <p className="setup-missing__files">
                                {model.availabilityMessage ||
                                  t("必要なモデルファイルが見つかりません。")}
                              </p>
                            </div>
                            {guide ? (
                              <a
                                className="secondary-button"
                                href={guide.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {t("取得先を開く")}
                              </a>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ul>
        <p className="section-footnote">
          {t("重みが無くても、文章と動画（絵コンテ）はすぐに作れます。画像と音楽は models/ にモデルを置くと使えるようになります。")}
        </p>
      </section>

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
