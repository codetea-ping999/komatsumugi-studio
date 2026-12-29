import { useEffect, useRef, useState } from "react";
import { useBackdropClose } from "../hooks/useBackdropClose";
import { useT } from "../i18n";
import {
  defaultViewState, describeViewState, loadSavedViews, makeViewId, persistSavedViews, sameViewState,
  type GalleryViewState, type SavedGalleryView,
} from "../lib/galleryViews";
import "./GalleryBrowser.css";

export function GalleryViewsPanel({ value, apply }: {
  value: GalleryViewState;
  apply: (state: GalleryViewState) => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useBackdropClose(() => dialog.current?.close());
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
      setError(t("ビュー名を入力してください。"));
      return;
    }
    commit([...views, { id: makeViewId(), name: trimmed, state: { ...value, options: { ...value.options }, tags: [...value.tags] } }]);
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

  return <>
    <button type="button" className="secondary-button" aria-haspopup="dialog"
      onClick={() => { setViews(loadSavedViews()); dialog.current?.showModal(); }}>
      {t("保存ビュー")} <strong>{views.length}</strong>
    </button>
    <dialog ref={dialog} className="gallery-editor gallery-editor--wide" aria-labelledby="views-heading"
      onCancel={() => dialog.current?.close()} {...backdrop}>
      <form onSubmit={event => event.preventDefault()}>
        <div className="gallery-actions">
          <h2 id="views-heading">{t("保存ビュー")}</h2>
          <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}>{t("閉じる")}</button>
        </div>
        <p className="gallery-confirm">{describeViewState(value, t)}</p>
        <div className="gallery-view-save">
          <label className="field-group">
            <span>{t("ビュー名")}</span>
            <input autoComplete="off" maxLength={60} value={name} onChange={event => setName(event.target.value)} />
          </label>
          <button type="button" className="primary-button" onClick={save}>{t("この条件を保存")}</button>
        </div>
        {error && <p role="alert">{error}</p>}
        <ul className="gallery-view-list">
          {views.map((view, index) => <li key={view.id}>
            {editingId === view.id ? <>
              <input autoComplete="off" maxLength={60} value={editName}
                onChange={event => setEditName(event.target.value)} aria-label={t("ビュー名")} />
              <button type="button" className="secondary-button" onClick={() => {
                if (editName.trim()) {
                  commit(views.map(item => item.id === view.id ? { ...item, name: editName.trim() } : item));
                }
                setEditingId(null);
              }}>{t("保存")}</button>
              <button type="button" className="secondary-button" onClick={() => setEditingId(null)}>{t("キャンセル")}</button>
            </> : <>
              <button type="button" className="view-apply" aria-pressed={sameViewState(view.state, value)}
                onClick={() => { apply({ ...view.state, options: { ...view.state.options }, tags: [...view.state.tags] }); dialog.current?.close(); }}>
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
  </>;
}
