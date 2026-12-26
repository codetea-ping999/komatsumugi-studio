import { useMemo, useState, type ReactNode } from "react";
import { OutputThumbnail } from "./MediaPreview";
import { formatScore, type GalleryItemResponse } from "../studio";
import type { GroupMode } from "../lib/galleryOptions";
import { useT } from "../i18n";

type GalleryPanelProps = {
  grid?: boolean;
  controls?: ReactNode;
  options?: ReactNode;
  renderTags?: (item: GalleryItemResponse) => ReactNode;
  total?: number;
  empty?: ReactNode;
  footer?: ReactNode;
  mediaLabel: string;
  items: GalleryItemResponse[];
  projectName: string | null;
  search: string;
  onSearchChange: (value: string) => void;
  selectedAssetId: string | null;
  onSelect: (assetId: string) => void;
  disabled: boolean;
  activeBatchId: string | null;
  onFilterByBatch: (batchId: string | null) => void;
  selectedIds?: string[];
  onToggleSelect?: (assetId: string) => void;
  onSelectPage?: (assetIds: string[], selected: boolean) => void;
  group?: GroupMode;
};

type GalleryRow =
  | { kind: "single"; item: GalleryItemResponse }
  | { kind: "group"; key: string; label: string; items: GalleryItemResponse[] };

/** Fold related items into one row so a 30-pattern sweep reads as one card. */
function groupItems(items: GalleryItemResponse[], mode: GroupMode): GalleryRow[] {
  if (mode === "none") {
    return items.map(item => ({ kind: "single", item }));
  }
  const rows: GalleryRow[] = [];
  const indexByKey = new Map<string, number>();
  for (const item of items) {
    let key: string | null = null;
    let label = item.prompt;
    if (mode === "batch") {
      key = item.batch_id;
      label = item.prompt;
    } else if (mode === "date") {
      // The person's own calendar day, not the UTC one in the timestamp.
      key = item.created_at ? new Date(item.created_at).toLocaleDateString("sv-SE") : null;
      label = key ?? "";
    } else if (mode === "project") {
      key = item.project_id || item.project_name || null;
      label = item.project_name || "";
    } else if (mode === "tag") {
      key = item.tags?.[0] ?? null;
      label = key ?? "";
    }
    if (!key) {
      rows.push({ kind: "single", item });
      continue;
    }
    const existing = indexByKey.get(key);
    if (existing === undefined) {
      indexByKey.set(key, rows.length);
      rows.push({ kind: "group", key, label, items: [item] });
    } else {
      const row = rows[existing];
      if (row.kind === "group") row.items.push(item);
    }
  }
  return rows;
}

export function GalleryPanel({
  grid, options, controls, renderTags, total, empty, footer,
  mediaLabel,
  items,
  projectName,
  search,
  onSearchChange,
  selectedAssetId,
  onSelect,
  disabled,
  activeBatchId,
  onFilterByBatch,
  selectedIds,
  onToggleSelect,
  onSelectPage,
  group = "batch",
}: GalleryPanelProps) {
  const t = useT();
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const rows = useMemo<GalleryRow[]>(() => grid
    ? items.map(item => ({ kind: "single", item }))
    : groupItems(items, group), [grid, items, group]);

  function toggleExpanded(key: string): void {
    setExpandedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  const selecting = selectedIds !== undefined && onToggleSelect !== undefined;
  const pageIds = items.map(item => item.asset_id);
  const allSelected = selecting && pageIds.length > 0 && pageIds.every(id => selectedIds!.includes(id));

  function renderItemButton(item: GalleryItemResponse, indented: boolean) {
    const checked = selectedIds?.includes(item.asset_id) ?? false;
    return (
      <div className="gallery-work" key={item.asset_id}>
        {selecting && <label className="gallery-select">
          <input type="checkbox" checked={checked} disabled={disabled}
            onChange={() => onToggleSelect!(item.asset_id)}
            aria-label={t("{label} を選択", { label: item.batch_label || item.prompt })} />
          <span>{t("選択")}</span>
        </label>}
        <button
          aria-pressed={selecting ? checked : item.asset_id === selectedAssetId}
          type="button"
          className={`gallery-item ${(selecting ? checked : item.asset_id === selectedAssetId) ? "is-active" : ""} ${
            indented ? "gallery-item--nested" : ""
          }`}
          onClick={() => selecting ? onToggleSelect!(item.asset_id) : onSelect(item.asset_id)}
          disabled={disabled}
        >
          <OutputThumbnail mediaType={item.media_type} outputPath={item.preview_path} />
          <div className="gallery-item__body">
            <div className="gallery-item__topline">
              <span className="history-item__media">{item.project_name || t("プロジェクトなし")}</span>
              <span className="history-score">
                {item.media_type === "3d"
                  ? t("形状検査 {score}", { score: formatScore(item.quality_score) })
                  : formatScore(item.quality_score_calibrated ?? item.quality_score)}
              </span>
            </div>
            <strong>{item.batch_label || item.prompt}</strong>
            <p>
              {t("{model} ・評価 {feedback} ・再利用 {reuse} ・書き出し {exports}", {
                model: item.model_id,
                feedback: item.feedback_count,
                reuse: item.reuse_count,
                exports: item.export_count,
              })}
            </p>
          </div>
        </button>
        {renderTags?.(item)}
      </div>
    );
  }

  return (
    <section className="section-card section-card--gallery">
      <div className="section-card__header">
        <div>
          <p className="eyebrow">{t("ライブラリ")}</p>
          <h2>{t("これまでの{media}", { media: t(mediaLabel) })}</h2>
        </div>
        <p className="section-footnote" aria-live="polite">
          {t("{count} 件", { count: total ?? items.length })}
          {projectName ? ` | ${projectName}` : ""}
        </p>
        {options}
      </div>
      <label className="field-group field-group--full">
        <span>{t("探す")}</span>
        <input
          type="search"
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={t("タグ、プロンプト、モデルなど")}
        />
      </label>
      {controls}
      {selecting && onSelectPage && pageIds.length > 0 && <label className="gallery-select gallery-select--page">
        <input type="checkbox" checked={allSelected} disabled={disabled}
          onChange={event => onSelectPage(pageIds, event.target.checked)} />
        <span>{t("このページをすべて選択")}</span>
      </label>}
      {activeBatchId ? (
        <div className="gallery-batch-filter">
          <span>{t("1 つのまとまりだけ表示中")}</span>
          <button type="button" className="secondary-button secondary-button--chip" onClick={() => onFilterByBatch(null)}>
            {t("絞り込みを解除 ×")}
          </button>
        </div>
      ) : null}
      <div className={grid && items.length ? "gallery-list gallery-grid" : "gallery-list"}>
        {rows.length > 0 ? (
          rows.map((row) => {
            if (row.kind === "single") {
              return renderItemButton(row.item, false);
            }
            const isExpanded = expandedKeys.has(row.key);
            const representative = row.items[0];
            return (
              <div className="gallery-batch-group" key={row.key}>
                <button
                  type="button"
                  className="gallery-item gallery-item--batch"
                  onClick={() => toggleExpanded(row.key)}
                  aria-expanded={isExpanded}
                >
                  <OutputThumbnail
                    mediaType={representative.media_type}
                    outputPath={representative.preview_path}
                  />
                  <div className="gallery-item__body">
                    <div className="gallery-item__topline">
                      <span className="history-item__media">
                        {group === "batch"
                          ? `Batch · ${row.items.length} ${row.items.length === 1 ? "item" : "items"}`
                          : t("{group} · {count} 件", {
                            group: t(group === "date" ? "日付" : group === "project" ? "プロジェクト" : "タグ"),
                            count: row.items.length,
                          })}
                      </span>
                      <span className="history-score">
                        {representative.media_type === "3d"
                          ? t("形状検査 {score}", { score: formatScore(representative.quality_score) })
                          : formatScore(
                            representative.quality_score_calibrated ?? representative.quality_score,
                          )}
                      </span>
                    </div>
                    <strong>{row.label || t("未分類")}</strong>
                    <p>{isExpanded ? t("押すと閉じます") : t("押すとこのまとまりを開きます")}</p>
                  </div>
                </button>
                {isExpanded ? (
                  <div className="gallery-batch-group__items">
                    {group === "batch" && <button
                      type="button"
                      className="secondary-button secondary-button--chip"
                      onClick={() => onFilterByBatch(row.key)}
                    >
                      {t("このまとまりだけ表示")}
                    </button>}
                    {row.items.map((item) => renderItemButton(item, true))}
                  </div>
                ) : null}
              </div>
            );
          })
        ) : (
          <div className="history-empty">
            {empty ?? t("生成が終わった成果物がここに並びます。")}
          </div>
        )}
      </div>
      {footer}
    </section>
  );
}

export default GalleryPanel;
