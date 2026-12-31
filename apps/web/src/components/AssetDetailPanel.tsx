import { useState, type FormEvent } from "react";
import { StagePreview } from "./MediaPreview";
import { FavoriteButton, type FavoriteChange } from "./FavoriteButton";
import { ImageTakeComparison } from "./ImageTakeComparison";
import { Model3DFactsPanel } from "./Model3DFacts";
import {
  followsInstructions,
  getQuickReviewIssueOptions,
  type QuickReviewIssueTag,
} from "../lib/quickReview";
import {
  formatDate,
  formatScore,
  isPlayableVideoAsset,
  type GalleryAssetDetailResponse,
  type ProjectResponse,
} from "../studio";
import { activeRuntimeName, assetDownloadUrl } from "../studioClient";
import { useStoredText } from "../hooks/useStoredText";
import { useT } from "../i18n";

export type FeedbackFormValues = {
  qualityRating: number;
  semanticRating: number | null;
  creativeRating: number | null;
  reuseIntent: boolean;
  exportReady: boolean;
  issueTags: string[];
  comments: string;
};

type AssetDetailPanelProps = {
  detail: GalleryAssetDetailResponse;
  projects: ProjectResponse[];
  assetProjectId: string;
  onAssetProjectIdChange: (value: string) => void;
  isAssetBusy: boolean;
  isFeedbackBusy: boolean;
  onOpenQuickReview: () => void;
  onQuickReview: (
    kind: "accept" | "revise" | "rerun" | "prepare",
    issueTags: QuickReviewIssueTag[],
  ) => Promise<boolean>;
  onReuse: () => void;
  onNewTake: () => void;
  onEditedTake?: () => void;
  canConditionMelody: boolean;
  melodyConditioningMessage: string;
  onConditionMelody: () => void;
  onLoadIntoComposer: () => void;
  onExport: () => void;
  onBindProject: () => void;
  onFavoriteChange: FavoriteChange;
  onSubmitFeedback: (values: FeedbackFormValues) => Promise<boolean>;
};

const RATING_OPTIONS = [1, 2, 3, 4, 5];

/**
 * Detail view for the selected gallery asset. Owns the feedback and
 * quick-review form state locally; mount with `key={detail.asset_id}` so those
 * transient fields reset when a different asset is selected.
 */
export function AssetDetailPanel({
  detail,
  projects,
  assetProjectId,
  onAssetProjectIdChange,
  isAssetBusy,
  isFeedbackBusy,
  onOpenQuickReview,
  onQuickReview,
  onReuse,
  onNewTake,
  onEditedTake,
  canConditionMelody,
  melodyConditioningMessage,
  onConditionMelody,
  onLoadIntoComposer,
  onExport,
  onBindProject,
  onFavoriteChange,
  onSubmitFeedback,
}: AssetDetailPanelProps) {
  const t = useT();
  const is3d = detail.media_type === "3d";
  const fixedIdentityReplay = is3d && detail.can_replay_without_seed === true;
  const hasSavedSeed = typeof detail.seed === "number" || typeof detail.request_snapshot?.seed === "number";
  const canReplay = hasSavedSeed || fixedIdentityReplay;
  const canRevise = followsInstructions(detail.model_id);
  const [isQuickReviewOpen, setIsQuickReviewOpen] = useState(false);
  const [quickReviewIssueTags, setQuickReviewIssueTags] = useState<QuickReviewIssueTag[]>([]);
  const [feedbackQuality, setFeedbackQuality] = useState("4");
  const [feedbackSemantic, setFeedbackSemantic] = useState(is3d ? "" : "4");
  const [feedbackCreative, setFeedbackCreative] = useState(is3d ? "" : "4");
  const [feedbackReuseIntent, setFeedbackReuseIntent] = useState(false);
  const [feedbackExportReady, setFeedbackExportReady] = useState(false);
  const [feedbackIssueTags, setFeedbackIssueTags] = useState("");
  const [feedbackComments, setFeedbackComments] = useStoredText(`feedback.${detail.asset_id}`);

  function closeQuickReview(): void {
    setIsQuickReviewOpen(false);
    setQuickReviewIssueTags([]);
  }

  function openQuickReview(): void {
    onOpenQuickReview();
    setQuickReviewIssueTags([]);
    setIsQuickReviewOpen(true);
  }

  function toggleQuickReviewIssueTag(issueTag: QuickReviewIssueTag): void {
    setQuickReviewIssueTags((current) =>
      current.includes(issueTag)
        ? current.filter((tag) => tag !== issueTag)
        : [...current, issueTag],
    );
  }

  async function runQuickReview(
    kind: "accept" | "revise" | "rerun" | "prepare",
    issueTags: QuickReviewIssueTag[],
  ): Promise<void> {
    const shouldClose = await onQuickReview(kind, issueTags);
    if (shouldClose) {
      closeQuickReview();
    }
  }

  async function handleFeedbackSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const semanticRating = Number.parseInt(feedbackSemantic, 10);
    const creativeRating = Number.parseInt(feedbackCreative, 10);
    const saved = await onSubmitFeedback({
      qualityRating: Number.parseInt(feedbackQuality, 10),
      semanticRating: Number.isFinite(semanticRating) ? semanticRating : null,
      creativeRating: Number.isFinite(creativeRating) ? creativeRating : null,
      reuseIntent: feedbackReuseIntent,
      exportReady: feedbackExportReady,
      issueTags: feedbackIssueTags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
      comments: feedbackComments.trim(),
    });
    if (saved) {
      setFeedbackComments("");
      setFeedbackIssueTags("");
    }
  }

  // #447: an Assembly MP4's preview_path is a still `*_preview.png`; play the
  // output itself and use the still as the poster frame.
  const playsVideo = isPlayableVideoAsset(detail.output_path);

  return (
    <div className="detail-grid">
      <div className="stage-stack">
        <StagePreview
          mediaType={detail.media_type}
          outputPath={playsVideo ? detail.output_path : detail.preview_path}
          posterPath={playsVideo ? detail.preview_path : null}
          title={detail.prompt}
          subtitle={detail.project_name || t("プロジェクトなし")}
        />
        {detail.media_type === "image" && detail.parent_asset_id && (
          <ImageTakeComparison detail={detail} sourceId={detail.parent_asset_id} />
        )}
        <FavoriteButton item={detail} onChange={onFavoriteChange} />
        <div className="asset-actions">
          <button
            type="button"
            className="dock-submit"
            onClick={() => {
              void runQuickReview("accept", []);
            }}
            disabled={isFeedbackBusy || isAssetBusy}
          >
            {t("採用")}
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={openQuickReview}
            disabled={isFeedbackBusy || isAssetBusy}
            aria-expanded={isQuickReviewOpen}
          >
            {t("少し直す")}
          </button>
        </div>
        {isQuickReviewOpen ? (
          <fieldset className="quick-review-panel">
            <legend>{t("どこを直しますか？")}</legend>
            <p>
              {canRevise
                ? t("選んだ修正理由を保存し、その内容を反映した派生案を作ります。")
                : t("このモデルは直しの指示を読み取れません。直したい点を選ぶと記録し、入力欄で言葉や設定を変えられます。")}
            </p>
            <div className="quick-review-options">
              {getQuickReviewIssueOptions(detail.media_type).map((option) => {
                const isSelected = quickReviewIssueTags.includes(option.id);
                return (
                  <label
                    key={option.id}
                    className={`quick-review-option ${isSelected ? "is-selected" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleQuickReviewIssueTag(option.id)}
                      disabled={isFeedbackBusy || isAssetBusy}
                    />
                    <span>{t(option.label)}</span>
                  </label>
                );
              })}
            </div>
            <div className="asset-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  void runQuickReview("rerun", []);
                }}
                disabled={isFeedbackBusy || isAssetBusy}
              >
                {t("判定を保存して作り直す")}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={closeQuickReview}
                disabled={isFeedbackBusy || isAssetBusy}
              >
                {t("キャンセル")}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  void runQuickReview("prepare", quickReviewIssueTags);
                }}
                disabled={isFeedbackBusy || isAssetBusy || quickReviewIssueTags.length === 0}
              >
                {t("設定とモデルを見直す")}
              </button>
              {canRevise ? (
                <button
                  type="button"
                  className="dock-submit"
                  onClick={() => {
                    void runQuickReview("revise", quickReviewIssueTags);
                  }}
                  disabled={isFeedbackBusy || isAssetBusy || quickReviewIssueTags.length === 0}
                >
                  {t("選んだ内容で再生成")}
                </button>
              ) : null}
            </div>
          </fieldset>
        ) : null}
        <div className="asset-actions">
          <button
            type="button"
            className="dock-submit"
            onClick={onReuse}
            disabled={isAssetBusy || !canReplay}
            aria-describedby={canReplay ? undefined : "missing-source-seed"}
          >
            {t("同じ設定でもう一度")}
          </button>
          {fixedIdentityReplay ? (
            <small className="field-help">{t("固定人物です。ポーズは入力欄に読み込んで変更できます。")}</small>
          ) : (
            <button type="button" className="secondary-button" onClick={onNewTake} disabled={isAssetBusy}>
              {t("別テイクを作る")}
            </button>
          )}
          {onEditedTake ? (
            <button type="button" className="secondary-button" onClick={onEditedTake} disabled={isAssetBusy}>
              {t("編集内容で別案を作る")}
            </button>
          ) : null}
          {!canReplay ? (
            <small id="missing-source-seed" className="field-help">
              {t("この作品は同じ結果を再現できません（乱数の種が残っていません）。似たものを作るには「別テイクを作る」を使ってください。")}
            </small>
          ) : null}
          <button
            type="button"
            className="secondary-button"
            onClick={onLoadIntoComposer}
            disabled={isAssetBusy}
          >
            {t("入力欄に読み込む")}
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={onExport}
            disabled={isAssetBusy}
          >
            {t("書き出す")}
          </button>
          {activeRuntimeName() === "browser" ? (
            <a className="secondary-button" href={assetDownloadUrl(detail.asset_id)} download>
              {t("ダウンロード")}
            </a>
          ) : null}
        </div>
        {detail.media_type === "audio" ? (
          <div className="melody-conditioning-action">
            <button
              type="button"
              className="secondary-button"
              onClick={onConditionMelody}
              disabled={isAssetBusy || !canConditionMelody}
              aria-describedby="melody-conditioning-help"
            >
              {t("メロディの参照に使う")}
            </button>
            <p id="melody-conditioning-help" className="section-footnote">
              {melodyConditioningMessage}
            </p>
          </div>
        ) : null}
        <div className="form-section">
          <div className="form-section__header">
            <div>
              <p className="eyebrow">{t("プロジェクト")}</p>
              <h3>{t("この成果物を入れるプロジェクト")}</h3>
            </div>
          </div>
          <label className="field-group field-group--full">
            <span>{t("プロジェクト")}</span>
            <select
              value={assetProjectId}
              onChange={(event) => onAssetProjectIdChange(event.target.value)}
              disabled={isAssetBusy}
            >
              <option value="">{t("プロジェクトなし")}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary-button"
            onClick={onBindProject}
            disabled={isAssetBusy}
          >
            {t("プロジェクトを変更")}
          </button>
        </div>
      </div>

      <div className="monitor-stack">
        <div className="metadata-grid">
          <div className="metadata-item">
            <span>{t("成果物 ID")}</span>
            <strong>{detail.asset_id}</strong>
          </div>
          <div className="metadata-item">
            <span>{t("モデル")}</span>
            <strong>{detail.model_id}</strong>
          </div>
          <div className="metadata-item">
            <span>{t("作成")}</span>
            <strong>{formatDate(detail.created_at)}</strong>
          </div>
          <div className="metadata-item">
            <span>{t("更新")}</span>
            <strong>{formatDate(detail.updated_at)}</strong>
          </div>
          <div className="metadata-item">
            <span>{t(is3d ? "形状検査（技術）" : "品質")}</span>
            <strong>
              {formatScore(is3d ? detail.quality_score : detail.quality_score_calibrated ?? detail.quality_score)}
            </strong>
          </div>
          <div className="metadata-item">
            <span>{t("内容の一致")}</span>
            <strong>
              {is3d ? t("自動評価なし") : formatScore(
                detail.semantic_alignment_score_calibrated ?? detail.semantic_alignment_score,
              )}
            </strong>
          </div>
          <div className="metadata-item">
            <span>{t("表現")}</span>
            <strong>
              {is3d ? t("自動評価なし") : formatScore(
                detail.creative_alignment_score_calibrated ?? detail.creative_alignment_score,
              )}
            </strong>
          </div>
          <div className="metadata-item">
            <span>{t("評価")}</span>
            <strong>{detail.feedback_count}</strong>
          </div>
        </div>

        {is3d ? <p className="section-footnote">{t("形状検査は構造とジオメトリの技術的な指標です。見た目や表現の採点ではありません。")}</p> : null}
        {detail.media_type === "3d" ? (
          <Model3DFactsPanel metadata={detail.metadata} outputPath={detail.output_path} />
        ) : null}

        <div className="form-section">
          <div className="form-section__header">
            <div>
              <p className="eyebrow">{t("来歴")}</p>
              <h3>{t("元にした成果物と書き出し")}</h3>
            </div>
          </div>
          <div className="asset-chip-row">
            <span className="form-section__mode">{t("再利用 {count}", { count: detail.reuse_count })}</span>
            <span className="form-section__mode">{t("書き出し {count}", { count: detail.export_count })}</span>
            <span className="form-section__mode">{t("評価 {count}", { count: detail.feedback_count })}</span>
          </div>
          <div className="asset-list">
            <div className="asset-path">
              <span>{t("元の成果物")}</span>
              <code>{detail.parent_asset_id ?? t("なし")}</code>
            </div>
            <div className="asset-path">
              <span>{t("来歴")}</span>
              <code>{detail.lineage.length > 0 ? detail.lineage.join(", ") : t("なし")}</code>
            </div>
            <div className="asset-path">
              <span>{t("書き出し")}</span>
              <code>
                {detail.export_paths.length > 0 ? detail.export_paths.join(", ") : t("なし")}
              </code>
            </div>
          </div>
        </div>

        <form className="form-section" onSubmit={(event) => void handleFeedbackSubmit(event)}>
          <div className="form-section__header">
            <div>
              <p className="eyebrow">{t("詳しい評価")}</p>
              <h3>{t("点数とメモを残す")}</h3>
            </div>
          </div>
          <div className="field-grid field-grid--controls">
            <label className="field-group">
              <span>{t("品質")}</span>
              <select
                value={feedbackQuality}
                onChange={(event) => setFeedbackQuality(event.target.value)}
                disabled={isFeedbackBusy}
              >
                {RATING_OPTIONS.map((rating) => (
                  <option key={rating} value={rating}>
                    {rating}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-group">
              <span>{t("内容の一致")}</span>
              <select
                value={feedbackSemantic}
                onChange={(event) => setFeedbackSemantic(event.target.value)}
                disabled={isFeedbackBusy}
              >
                {is3d ? <option value="">{t("未評価")}</option> : null}
                {RATING_OPTIONS.map((rating) => (
                  <option key={rating} value={rating}>
                    {rating}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-group">
              <span>{t("表現")}</span>
              <select
                value={feedbackCreative}
                onChange={(event) => setFeedbackCreative(event.target.value)}
                disabled={isFeedbackBusy}
              >
                {is3d ? <option value="">{t("未評価")}</option> : null}
                {RATING_OPTIONS.map((rating) => (
                  <option key={rating} value={rating}>
                    {rating}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="feedback-toggles">
            <label>
              <input
                type="checkbox"
                checked={feedbackReuseIntent}
                onChange={(event) => setFeedbackReuseIntent(event.target.checked)}
                disabled={isFeedbackBusy}
              />
              {t("再利用の候補")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={feedbackExportReady}
                onChange={(event) => setFeedbackExportReady(event.target.checked)}
                disabled={isFeedbackBusy}
              />
              {t("書き出してよい")}
            </label>
          </div>
          <label className="field-group field-group--full">
            <span>{t("気になる点（カンマ区切り）")}</span>
            <input
              type="text"
              value={feedbackIssueTags}
              onChange={(event) => setFeedbackIssueTags(event.target.value)}
              placeholder={t("例：構図, 光")}
              disabled={isFeedbackBusy}
            />
          </label>
          <label className="field-group field-group--full">
            <span>{t("メモ")}</span>
            <textarea
              rows={3}
              value={feedbackComments}
              onChange={(event) => setFeedbackComments(event.target.value)}
              placeholder={t("使う前に直したいところ")}
              disabled={isFeedbackBusy}
            />
          </label>
          <button type="submit" className="dock-submit" disabled={isFeedbackBusy}>
            {isFeedbackBusy ? t("保存中...") : t("評価を保存")}
          </button>
        </form>

        <details className="request-snapshot">
          <summary>{t("送信した設定（JSON）")}</summary>
          <pre>{JSON.stringify(detail.request_snapshot, null, 2)}</pre>
        </details>
      </div>
    </div>
  );
}

export default AssetDetailPanel;
