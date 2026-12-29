import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { tagLabel } from "../lib/tagGroups";
import { saveWorkTags } from "../lib/galleryApi";
import { readRecentTags, rememberRecentTags } from "../lib/recentTags";
import {
  isGifAsset, isPlayableVideoAsset, normalizeModelOption, toComposerMediaType,
  type GalleryAssetDetailResponse, type GalleryItemResponse, type ModelsResponse,
} from "../studio";
import { createOutputUrl, requestJson } from "../studioClient";
import { CopyPromptButton } from "./CopyPromptButton";
import { FavoriteButton, type FavoriteChange } from "./FavoriteButton";
import { TagEditor } from "./GalleryTags";
import { ImmersiveImage } from "./ImmersiveImage";
import { StagePreview } from "./MediaPreview";
import { ModelDetailsDialog } from "./ModelDetailsDialog";
import { RelatedWorks, type RelatedView } from "./RelatedWorks";
import type { ModelOption } from "./promptFormTypes";
import "./WorkPage.css";

type Props = {
  workId: string;
  /** The works of the list page this one was opened from, for previous and next. */
  siblings: string[];
  open: (assetId: string, options?: { replace?: boolean }) => void;
  close: () => void;
  inspect: (assetId: string) => void;
  onFavoriteChange: FavoriteChange;
  onSaved: (item: GalleryItemResponse) => void;
  disabled: boolean;
};

/** The model that ran; a request may have left it to the default. */
function modelOf(work: GalleryAssetDetailResponse): string {
  const ran = work.metadata?.model_id;
  if (typeof ran === "string" && ran) return ran;
  return work.model_id && work.model_id !== "default" ? work.model_id : "";
}

export function WorkPage({ workId, siblings, open, close, inspect, onFavoriteChange, onSaved, disabled }: Props) {
  const t = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  const related = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ id: string; work: GalleryAssetDetailResponse | null }>();
  const [attempt, setAttempt] = useState(0);
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const [immersive, setImmersive] = useState(false);
  const [editing, setEditing] = useState<{ counts: Record<string, number> }>();
  const [modelShown, setModelShown] = useState(false);
  const [models, setModels] = useState<{ media: string; list: ModelOption[] | null }>();
  // Kept per work, so opening another one starts from its related works.
  const [view, setView] = useState<{ id: string; view: RelatedView }>();

  useEffect(() => {
    const controller = new AbortController();
    requestJson<GalleryAssetDetailResponse>(`/gallery/${encodeURIComponent(workId)}`, { signal: controller.signal })
      .then(work => { if (!controller.signal.aborted) setLoaded({ id: workId, work }); })
      .catch(() => { if (!controller.signal.aborted) setLoaded({ id: workId, work: null }); });
    return () => controller.abort();
  }, [workId, attempt]);

  const ready = loaded?.id === workId;
  const work = loaded?.work ?? null;
  const shownId = work?.asset_id;
  useEffect(() => {
    if (shownId) heading.current?.focus({ preventScroll: true });
  }, [shownId]);

  const place = siblings.indexOf(workId);
  const previous = place > 0 ? siblings[place - 1] : undefined;
  const next = place >= 0 ? siblings[place + 1] : undefined;
  const goPrevious = previous ? () => open(previous, { replace: true }) : undefined;
  const goNext = next ? () => open(next, { replace: true }) : undefined;

  const bar = <div className="work-page__bar">
    <button type="button" className="secondary-button" onClick={close}>← {t("一覧に戻る")}</button>
    {place >= 0 && siblings.length > 1 && <div className="gallery-actions">
      <button type="button" className="secondary-button" disabled={!goPrevious} onClick={goPrevious}>{t("前の作品")}</button>
      <span aria-live="polite">{place + 1} / {siblings.length}</span>
      <button type="button" className="secondary-button" disabled={!goNext} onClick={goNext}>{t("次の作品")}</button>
    </div>}
  </div>;

  if (!work) {
    return <div className="work-page">{bar}
      {!ready ? <p role="status">{t("読み込み中…")}</p>
        : <div role="alert" className="section-card">{t("この作品を開けませんでした。削除されたか、Studio に接続できていません。")}
          <button type="button" className="secondary-button" onClick={() => {
            setLoaded(undefined);
            setAttempt(n => n + 1);
          }}>{t("再試行")}</button></div>}
    </div>;
  }

  const media = toComposerMediaType(work.media_type);
  const tags = work.tags ?? [];
  const model = modelOf(work);
  const src = createOutputUrl(work.output_path || work.preview_path);
  const isStill = work.media_type === "image" && src && !isGifAsset(work.output_path);
  const playsVideo = isPlayableVideoAsset(work.output_path);
  const currentView: RelatedView = view?.id === work.asset_id ? view.view : { kind: "related" };
  const modelList = models && models.media === media ? models.list : undefined;

  function patch(change: Partial<GalleryAssetDetailResponse>) {
    setLoaded(current => current?.work ? { ...current, work: { ...current.work, ...change } } : current);
  }
  function showBelow(nextView: RelatedView) {
    setView({ id: work!.asset_id, view: nextView });
    related.current?.scrollIntoView?.({ block: "start" });
  }
  function loadModels() {
    setModels(undefined);
    requestJson<ModelsResponse>(`/models?media_type=${encodeURIComponent(media)}`)
      .then(payload => setModels({ media, list: payload.models.map(normalizeModelOption) }))
      .catch(() => setModels({ media, list: null }));
  }
  function editTags() {
    setEditing({ counts: {} });
    // Only for the suggestions; the editor works without them.
    requestJson<{ tag_counts: Record<string, number> }>("/gallery/browse?limit=1")
      .then(page => setEditing(current => current && { counts: page.tag_counts }))
      .catch(() => undefined);
  }

  return <article className="work-page" aria-busy={!ready} aria-labelledby="work-title">
    {bar}
    <div className="work-page__body">
      <div className="work-page__stage">
        {isStill ? brokenSrc === src
          ? <p role="alert">{t("画像を開けませんでした")}</p>
          : <button type="button" className="immersive-open" aria-label={t("画像を大きく表示")}
            onClick={() => setImmersive(true)}>
            <img src={src} alt={work.prompt} onError={() => setBrokenSrc(src)} />
          </button>
          : <StagePreview mediaType={work.media_type}
            outputPath={playsVideo ? work.output_path : work.preview_path}
            posterPath={playsVideo ? work.preview_path : null}
            title={work.prompt} subtitle={work.project_name || t("プロジェクトなし")} />}
      </div>
      <aside className="section-card work-page__info">
        <h1 id="work-title" ref={heading} tabIndex={-1}>{work.batch_label || work.prompt || t("作品")}</h1>
        {work.batch_label && work.prompt && <p className="work-page__prompt">{work.prompt}</p>}
        <div className="work-page__row">
          <FavoriteButton key={work.asset_id} item={work} onChange={(id, favorite) => {
            if (id === work.asset_id) patch({ favorite });
            onFavoriteChange(id, favorite);
          }} />
          <CopyPromptButton key={`copy-${work.asset_id}`} prompt={work.prompt} />
        </div>
        <div>
          <span className="work-page__label">{t("モデル")}</span>
          {model ? <button type="button" className="secondary-button work-page__model" aria-haspopup="dialog"
            onClick={() => { setModelShown(true); if (!modelList) loadModels(); }}>{model}<span className="work-page__chevron" aria-hidden="true">›</span></button>
            : <span>{t("記録なし")}</span>}
        </div>
        <div>
          <span className="work-page__label">{t("タグ")}</span>
          <div className="gallery-chips">
            {tags.map(tag => <button type="button" key={tag}
              aria-pressed={currentView.kind === "tag" && currentView.name === tag}
              onClick={() => showBelow({ kind: "tag", name: tag })}>#{tagLabel(tag)}</button>)}
            <button type="button" disabled={disabled} onClick={editTags}>{t(tags.length ? "タグを編集" : "タグを付ける")}</button>
          </div>
        </div>
        {work.project_name && <div><span className="work-page__label">{t("プロジェクト")}</span>{work.project_name}</div>}
        <button type="button" className="primary-button" disabled={disabled}
          onClick={() => inspect(work.asset_id)}>{t("判定・再利用・書き出し")}</button>
      </aside>
    </div>
    <div ref={related} className="work-page__related">
      <RelatedWorks key={work.asset_id} assetId={work.asset_id} tags={tags} view={currentView}
        setView={nextView => setView({ id: work.asset_id, view: nextView })} open={id => open(id)} />
    </div>
    {immersive && isStill && <ImmersiveImage src={src} alt={work.prompt} close={() => setImmersive(false)}
      onPrevious={goPrevious} onNext={goNext} />}
    {modelShown && model && <ModelDetailsDialog id={model} failed={modelList === null}
      model={modelList ? modelList.find(option => option.id === model) ?? null : undefined}
      retry={loadModels} close={() => setModelShown(false)}
      showWorks={() => { setModelShown(false); showBelow({ kind: "model", name: model }); }} />}
    {editing && <TagEditor tags={tags} title={work.batch_label || work.prompt} counts={editing.counts}
      suggestions={readRecentTags()} close={() => setEditing(undefined)} persist={async (nextTags, signal) => {
        const item = await saveWorkTags(work.asset_id, nextTags, signal);
        if (signal.aborted) return;
        rememberRecentTags(nextTags);
        setEditing(undefined);
        patch({ tags: item.tags ?? [] });
        setView(undefined);
        onSaved(item);
      }} />}
  </article>;
}
