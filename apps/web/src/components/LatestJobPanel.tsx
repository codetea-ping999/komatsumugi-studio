import { useEffect, useRef, useState, type ReactNode } from "react";
import { FavoriteButton, type FavoriteChange } from "./FavoriteButton";
import { OutputThumbnail, StagePreview } from "./MediaPreview";
import {
  extractJobQualityScore,
  formatDate,
  formatPercent,
  formatScore,
  isPlayableVideoAsset,
  terminalStatuses,
  type GalleryItemResponse,
  type JobResponse,
} from "../studio";
import { jobStatusLabel } from "../lib/jobStatus";
import { friendlyError } from "../lib/friendlyError";
import { formatElapsed } from "../lib/elapsed";
import { useT } from "../i18n";

type LatestJobPanelProps = {
  latestJob: JobResponse | null;
  onCancel: () => Promise<void>;
  jobAssets?: GalleryItemResponse[];
  selectedAssetId?: string | null;
  onSelectAsset?: (assetId: string) => void;
  onFavoriteChange?: FavoriteChange;
  /** Set when the job ran a built-in rule instead of an AI model: what it made. */
  placeholderNote?: string | null;
  /** Shown until the first job: what this screen can make. */
  emptyNote?: ReactNode;
};

/** Ticks on its own so the preview below does not re-render every second. */
function ElapsedTime({ since }: { since: string }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = formatElapsed(since, now);
  return elapsed ? <span className="job-elapsed">{t("経過 {time}", { time: elapsed })}</span> : null;
}

export function LatestJobPanel({
  latestJob,
  onCancel,
  jobAssets = [],
  selectedAssetId = null,
  onSelectAsset,
  onFavoriteChange,
  placeholderNote = null,
  emptyNote,
}: LatestJobPanelProps) {
  const t = useT();
  const cancelRequestInFlight = useRef(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const orderedJobAssets = [...jobAssets].sort(
    (left, right) =>
      (left.variation_index ?? Number.MAX_SAFE_INTEGER) -
      (right.variation_index ?? Number.MAX_SAFE_INTEGER),
  );
  const selectedJobAsset =
    orderedJobAssets.find((asset) => asset.asset_id === selectedAssetId) ??
    orderedJobAssets[0];
  // #447: an Assembly MP4's preview is a still `*_preview.png`; play the output
  // itself and use the still as the poster frame.
  const stageOutputPath = selectedJobAsset
    ? selectedJobAsset.output_path
    : (latestJob?.result?.outputs[0] ?? null);
  const stagePosterPath = selectedJobAsset
    ? selectedJobAsset.preview_path
    : (latestJob?.result?.previews[0] ?? null);
  const stageVideoPath = isPlayableVideoAsset(stageOutputPath) ? stageOutputPath : null;

  async function handleCancel(): Promise<void> {
    if (cancelRequestInFlight.current) {
      return;
    }
    cancelRequestInFlight.current = true;
    setIsCancelling(true);
    try {
      await onCancel();
    } finally {
      cancelRequestInFlight.current = false;
      setIsCancelling(false);
    }
  }

  const cancellationPending = isCancelling || latestJob?.status === "cancel_requested";

  return (
    <section className="section-card section-card--monitor" id="latest-job">
      <div className="section-card__header">
        <div>
          <p className="eyebrow">{t("最新のジョブ")}</p>
          <h2>{t("進み具合と結果")}</h2>
        </div>
      </div>
      {latestJob ? (
        <div className="monitor-stack">
          <div className="gallery-item__topline">
            <span className={`status-chip status-chip--${latestJob.status}`} role="status">
              {t(jobStatusLabel(latestJob.status))}
            </span>
            {terminalStatuses.has(latestJob.status) ? null : (
              <ElapsedTime since={latestJob.created_at} />
            )}
            <span className="history-score">{formatPercent(latestJob.progress * 100)}</span>
          </div>
          {placeholderNote ? <p className="model-availability-note">{placeholderNote}</p> : null}
          {latestJob.status === "failed" ? (
            <div className="job-failure">
              <strong>{t("生成できませんでした")}</strong>
              <p>
                {latestJob.error_message
                  ? friendlyError(latestJob.error_message, t)
                  : t("理由は記録されていません。")}
              </p>
              <p className="section-footnote">
                {t("入力した内容は残っています。直してからもう一度生成できます。")}
              </p>
              {latestJob.error_message &&
              friendlyError(latestJob.error_message, t) !== latestJob.error_message ? (
                <details>
                  <summary>{t("元のエラー")}</summary>
                  <code>{latestJob.error_message}</code>
                </details>
              ) : null}
            </div>
          ) : null}
          {!terminalStatuses.has(latestJob.status) ? (
            <div className="cast-circle" aria-hidden="true">
              <svg viewBox="0 0 200 200">
                <g className="cast-circle__ring--outer">
                  <circle cx="100" cy="100" r="92" fill="none" stroke="var(--hud-line)" strokeWidth="1" strokeDasharray="2 6" />
                  <polygon points="100,14 175,143 25,143" fill="none" stroke="var(--hud-rune)" strokeWidth="1" />
                </g>
                <g className="cast-circle__ring--inner">
                  <circle cx="100" cy="100" r="80" fill="none" stroke="var(--hud-line)" strokeWidth="6" strokeDasharray="1 9" />
                  <polygon points="100,186 25,57 175,57" fill="none" stroke="var(--hud-rune)" strokeWidth="1" />
                </g>
                <circle cx="100" cy="100" r="70" fill="none" stroke="var(--border-soft)" strokeWidth="5" />
                <circle
                  className="cast-circle__arc"
                  cx="100"
                  cy="100"
                  r="70"
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeDasharray="440"
                  strokeDashoffset={440 - 440 * Math.min(1, Math.max(0, latestJob.progress))}
                  transform="rotate(-90 100 100)"
                />
              </svg>
              <div className="cast-circle__label">
                {Math.round(Math.min(1, Math.max(0, latestJob.progress)) * 100)}%
                <small>{t("構築中")}</small>
              </div>
            </div>
          ) : null}
          {!terminalStatuses.has(latestJob.status) ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                void handleCancel();
              }}
              disabled={cancellationPending}
              aria-busy={cancellationPending}
            >
              {cancellationPending ? t("中断しています...") : t("中断する")}
            </button>
          ) : null}
          {/* Nothing to show yet is not an error: wait for an output. */}
          {latestJob.status !== "succeeded" && !stageOutputPath ? null : (
            <StagePreview
              mediaType={latestJob.media_type}
              outputPath={
                stageVideoPath ??
                selectedJobAsset?.preview_path ??
                selectedJobAsset?.output_path ??
                latestJob.result?.previews[0] ??
                latestJob.result?.outputs[0] ??
                null
              }
              posterPath={stageVideoPath ? stagePosterPath : null}
              title={latestJob.request.prompt}
              subtitle={latestJob.request.model_id || "default"}
            />
          )}
          {selectedJobAsset && onFavoriteChange ? (
            <FavoriteButton
              key={selectedJobAsset.asset_id}
              item={selectedJobAsset}
              onChange={onFavoriteChange}
            />
          ) : null}
          {orderedJobAssets.length > 1 ? (
            <div
              className="variation-comparison"
              role="group"
              aria-label={t("作った別案")}
            >
              <div className="variation-comparison__header">
                <strong>{t("別案を見比べる")}</strong>
                <span>{t("{count} 件", { count: orderedJobAssets.length })}</span>
              </div>
              <div className="variation-comparison__grid">
                {orderedJobAssets.map((asset, index) => {
                  const variationNumber = (asset.variation_index ?? index) + 1;
                  const isSelected = asset.asset_id === selectedJobAsset?.asset_id;
                  return (
                    <button
                      key={asset.asset_id}
                      type="button"
                      className={`variation-comparison__item ${
                        isSelected ? "is-selected" : ""
                      }`}
                      aria-pressed={isSelected}
                      aria-label={
                        asset.seed === null
                          ? t("別案 {number} を選ぶ", { number: variationNumber })
                          : t("別案 {number}（シード {seed}）を選ぶ", {
                              number: variationNumber,
                              seed: asset.seed,
                            })
                      }
                      onClick={() => onSelectAsset?.(asset.asset_id)}
                    >
                      <OutputThumbnail
                        mediaType={asset.media_type}
                        outputPath={asset.preview_path ?? asset.output_path}
                      />
                      <span>{t("別案 {number}", { number: variationNumber })}</span>
                      <small>
                        {asset.seed === null ? t("シード不明") : t("シード {seed}", { seed: asset.seed })}
                      </small>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          <div className="metadata-grid">
            <div className="metadata-item">
              <span>{t("プロンプト")}</span>
              <strong>{latestJob.request.prompt}</strong>
            </div>
            <div className="metadata-item">
              <span>{t("プロジェクト")}</span>
              <strong>{latestJob.project_id ?? t("プロジェクトなし")}</strong>
            </div>
            <div className="metadata-item">
              <span>{t("品質")}</span>
              <strong>{placeholderNote ? t("対象外（AI なし）") : formatScore(extractJobQualityScore(latestJob))}</strong>
            </div>
            <div className="metadata-item">
              <span>{t("更新")}</span>
              <strong>{formatDate(latestJob.updated_at)}</strong>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="empty-stage">
            <div>
              <h3>{t("まだ生成していません")}</h3>
              <p>{t("入力欄から生成すると、進み具合と結果がここに出ます。")}</p>
            </div>
          </div>
          {emptyNote}
        </>
      )}
    </section>
  );
}

export default LatestJobPanel;
