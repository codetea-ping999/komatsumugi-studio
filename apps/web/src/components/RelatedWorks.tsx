import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { tagLabel } from "../lib/tagGroups";
import { mediaTypeLabels, type GalleryItemResponse } from "../studio";
import { requestJson } from "../studioClient";
import type { MediaType } from "./promptFormTypes";
import { OutputThumbnail } from "./MediaPreview";

/** What the row of works under a picture shows. */
export type RelatedView = { kind: "related" } | { kind: "tag" | "model"; name: string };

type Reason = "character" | "take" | "tag" | "words";
type Row = { item: GalleryItemResponse; reason?: Reason };
type Loaded = { key: string; rows: Row[] | null; total: number };

const reasonLabels: Record<Reason, string> = {
  character: "同じキャラクター",
  take: "別テイク",
  tag: "同じタグ",
  words: "似た言葉",
};
const kinds = ["image", "video", "3d", "audio"] as MediaType[];
const size = 24;

export function RelatedWorks({ assetId, tags, view, setView, open }: {
  assetId: string;
  tags: string[];
  view: RelatedView;
  setView: (view: RelatedView) => void;
  open: (assetId: string) => void;
}) {
  const t = useT();
  const [kind, setKind] = useState<MediaType | "">("");
  const [count, setCount] = useState(size);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>();
  const latest = useRef("");

  const name = view.kind === "related" ? "" : view.name;
  // Tags belong in the key: editing them changes what is related.
  const key = JSON.stringify([assetId, view.kind, name, kind, count, attempt, view.kind === "related" ? tags : null]);
  useEffect(() => {
    latest.current = key;
    const controller = new AbortController();
    const signal = controller.signal;
    async function load(): Promise<Omit<Loaded, "key">> {
      if (view.kind === "related") {
        const rows = await requestJson<Row[]>(`/gallery/${encodeURIComponent(assetId)}/related?limit=${size}`, { signal });
        return { rows, total: rows.length };
      }
      const params = new URLSearchParams({ limit: String(Math.min(count, 100)) });
      if (kind) params.set("media_type", kind);
      if (view.kind === "tag") params.set("tag", name);
      else { params.set("target", "model"); params.set("q", name); }
      const page = await requestJson<{ items: GalleryItemResponse[]; total: number }>(`/gallery/browse?${params}`, { signal });
      return { rows: page.items.map(item => ({ item })), total: page.total };
    }
    load()
      .then(result => { if (latest.current === key && !signal.aborted) setLoaded({ key, ...result }); })
      .catch(() => { if (!signal.aborted) setLoaded({ key, rows: null, total: 0 }); });
    return () => controller.abort();
    // `key` stands for every value read above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  function choose(next: RelatedView) {
    setKind("");
    setCount(size);
    setView(next);
  }

  const current = loaded?.key === key ? loaded : undefined;
  // Keep the earlier rows in place while more of the same list loads.
  const shown = current ?? (count > size ? loaded : undefined);
  const heading = view.kind === "related" ? t("関連する作品")
    : view.kind === "tag" ? `#${tagLabel(view.name)}` : t("{model} の作品", { model: view.name });

  return <section className="related-works section-card" aria-labelledby="related-heading">
    <div className="related-works__head">
      <h2 id="related-heading">{heading}</h2>
      {view.kind !== "related" && shown?.rows && <span aria-live="polite">{t("{count} 件", { count: shown.total })}</span>}
    </div>
    <div className="gallery-chips" role="group" aria-label={t("下に並べる作品")}>
      <button type="button" aria-pressed={view.kind === "related"} onClick={() => choose({ kind: "related" })}>{t("関連")}</button>
      {tags.map(tag => <button type="button" key={tag} aria-pressed={view.kind === "tag" && view.name === tag}
        onClick={() => choose({ kind: "tag", name: tag })}>#{tagLabel(tag)}</button>)}
      {view.kind === "model" && <button type="button" aria-pressed="true">{view.name}</button>}
    </div>
    {view.kind !== "related" && <div className="gallery-chips" role="group" aria-label={t("種類")}>
      <button type="button" aria-pressed={!kind} onClick={() => { setKind(""); setCount(size); }}>{t("すべて")}</button>
      {kinds.map(option => <button type="button" key={option} aria-pressed={kind === option}
        onClick={() => { setKind(option); setCount(size); }}>{t(mediaTypeLabels[option])}</button>)}
    </div>}
    {!shown ? <p role="status">{t("読み込み中…")}</p>
      : !shown.rows ? <div role="alert">{t("作品を読み込めませんでした。")}
        <button type="button" className="secondary-button" onClick={() => setAttempt(n => n + 1)}>{t("再試行")}</button></div>
      : shown.rows.length === 0 ? <p>{view.kind === "related"
        ? t("関連する作品はまだありません。タグを付けると、同じタグの作品がここに並びます。")
        : t("条件に合う作品がありません。")}</p>
      : <ul className="related-works__grid">
        {shown.rows.map(({ item, reason }) => <li key={item.asset_id}>
          <button type="button" className="related-work" aria-current={item.asset_id === assetId || undefined}
            disabled={item.asset_id === assetId} onClick={() => open(item.asset_id)}>
            <OutputThumbnail mediaType={item.media_type} outputPath={item.preview_path} />
            <strong>{item.batch_label || item.prompt}</strong>
            <span>{item.asset_id === assetId ? t("表示中")
              : [item.media_type in mediaTypeLabels && t(mediaTypeLabels[item.media_type as MediaType]),
                reason && t(reasonLabels[reason])].filter(Boolean).join("・")}</span>
          </button>
        </li>)}
      </ul>}
    {view.kind !== "related" && shown?.rows && shown.rows.length < Math.min(shown.total, 100) &&
      <button type="button" className="secondary-button" disabled={!current} onClick={() => setCount(n => n + size)}>
        {t("もっと見る")}</button>}
  </section>;
}
