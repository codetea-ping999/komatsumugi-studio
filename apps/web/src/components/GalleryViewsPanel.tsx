import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import type { GalleryItemResponse } from "../studio";
import { requestJson } from "../studioClient";
import {
  defaultViewState, describeViewState, loadSavedViews, makeViewId, persistSavedViews, sameViewState,
  type GalleryViewState, type SavedGalleryView,
} from "../lib/galleryViews";
import { OutputThumbnail } from "./MediaPreview";
import "./GalleryBrowser.css";

type ShelfPage = { total: number; items: GalleryItemResponse[] };

/** The newest work on a shelf and how many there are; a shelf still works without them. */
function ShelfButton({ view, isOn, query, onPress }: {
  view: SavedGalleryView;
  isOn: boolean;
  query: string;
  onPress: () => void;
}) {
  const t = useT();
  const [page, setPage] = useState<ShelfPage | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    requestJson<ShelfPage>("/gallery/browse?" + query, { signal: controller.signal })
      .then(next => { if (!controller.signal.aborted) setPage(next); })
      .catch(() => { if (!controller.signal.aborted) setPage(null); });
    return () => controller.abort();
  }, [query]);
  const cover = page?.items?.[0];
  return <button type="button" className="gallery-shelf__item" aria-pressed={isOn} onClick={onPress}>
    {cover
      ? <OutputThumbnail mediaType={cover.media_type} outputPath={cover.preview_path ?? cover.output_path} />
      : <span className="gallery-shelf__blank" aria-hidden="true" />}
    <span className="gallery-shelf__copy">
      <strong>{view.name}</strong>
      <small>{describeViewState(view.state, t)}{page ? ` · ${t("{count} 件", { count: page.total })}` : ""}</small>
    </span>
  </button>;
}

export function GalleryViewsPanel({ value, apply, queryFor }: {
  value: GalleryViewState;
  apply: (state: GalleryViewState) => void;
  /** The browse query of a saved view, for the picture and count on its shelf. */
  queryFor: (state: GalleryViewState, limit: number) => string;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [views, setViews] = useState<SavedGalleryView[]>(() => loadSavedViews());
  const [name, setName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    return () => { if (node.open) node.close(); };
  }, []);

  function commit(next: SavedGalleryView[]) {
    setViews(next);
    persistSavedViews(next);
  }

  function save() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("棚の名前を入力してください。"));
      return;
    }
    commit([...views, { id: makeViewId(), name: trimmed, state: copyOf(value) }]);
    setName("");
    setError("");
  }

  function move(index: number, delta: number) {
    const next = [...views];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    commit(next);
  }

  function copyOf(state: GalleryViewState): GalleryViewState {
    return { ...state, options: { ...state.options }, tags: [...state.tags] };
  }
  const openDialog = () => { setViews(loadSavedViews()); dialog.current?.showModal(); };

  return <section className="gallery-shelf" aria-labelledby="shelf-heading">
    <div className="gallery-actions">
      <div>
        <h3 id="shelf-heading">{t("棚")}</h3>
        <p>{t("よく見る組み合わせを置いておく場所です。押すとその作品だけになります。")}</p>
      </div>
      <div className="gallery-chips">
        <button type="button" aria-haspopup="dialog" onClick={openDialog}>{t("いまの条件を棚に置く")}</button>
        <button type="button" aria-haspopup="dialog" onClick={openDialog}>{t("棚を整理")}</button>
      </div>
    </div>
    <div className="gallery-shelf__row" role="group" aria-label={t("棚")}>
      {views.map(view => {
        // The project is chosen at the top of the screen; a shelf never changes it.
        const isOn = sameViewState({ ...view.state, projectId: value.projectId }, value);
        return <ShelfButton key={view.id} view={view} isOn={isOn} query={queryFor(view.state, 1)}
          onPress={() => apply(isOn ? defaultViewState() : copyOf(view.state))} />;
      })}
    </div>
    <dialog ref={dialog} className="gallery-editor gallery-editor--wide" aria-labelledby="views-heading"
      onCancel={() => dialog.current?.close()}>
      <form onSubmit={event => event.preventDefault()}>
        <div className="gallery-actions">
          <h2 id="views-heading">{t("棚を整理")}</h2>
          <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}>{t("閉じる")}</button>
        </div>
        <p className="gallery-confirm">{describeViewState(value, t)}</p>
        <div className="gallery-view-save">
          <label className="field-group">
            <span>{t("棚の名前")}</span>
            <input autoComplete="off" maxLength={60} value={name} onChange={event => setName(event.target.value)} />
          </label>
          <button type="button" className="primary-button" onClick={save}>{t("この条件を棚に置く")}</button>
        </div>
        {error && <p role="alert">{error}</p>}
        <ul className="gallery-view-list">
          {views.map((view, index) => <li key={view.id}>
            {editingId === view.id ? <>
              <input autoComplete="off" maxLength={60} value={editName}
                onChange={event => setEditName(event.target.value)} aria-label={t("棚の名前")} />
              <button type="button" className="secondary-button" onClick={() => {
                if (editName.trim()) {
                  commit(views.map(item => item.id === view.id ? { ...item, name: editName.trim() } : item));
                }
                setEditingId(null);
              }}>{t("保存")}</button>
              <button type="button" className="secondary-button" onClick={() => setEditingId(null)}>{t("キャンセル")}</button>
            </> : <>
              <button type="button" className="view-apply" aria-pressed={sameViewState({ ...view.state, projectId: value.projectId }, value)}
                onClick={() => { apply(copyOf(view.state)); dialog.current?.close(); }}>
                <strong>{view.name}</strong>
                <small>{describeViewState(view.state, t)}</small>
              </button>
              <button type="button" className="secondary-button secondary-button--chip"
                onClick={() => { setEditingId(view.id); setEditName(view.name); }}>{t("名前変更")}</button>
              <button type="button" className="secondary-button secondary-button--chip"
                disabled={!index} onClick={() => move(index, -1)} aria-label={t("上へ移動")}>↑</button>
              <button type="button" className="secondary-button secondary-button--chip"
                disabled={index === views.length - 1} onClick={() => move(index, 1)} aria-label={t("下へ移動")}>↓</button>
              <button type="button" className="secondary-button secondary-button--chip danger"
                onClick={() => commit(views.filter(item => item.id !== view.id))}>{t("削除")}</button>
            </>}
          </li>)}
        </ul>
        <div className="gallery-actions">
          <button type="button" className="secondary-button" onClick={() => apply({ ...defaultViewState() })}>
            {t("すべての条件をクリア")}
          </button>
        </div>
      </form>
    </dialog>
  </section>;
}
