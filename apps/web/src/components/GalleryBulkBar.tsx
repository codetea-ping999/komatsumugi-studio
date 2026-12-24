import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { bulkUpdateGalleryTags, type BulkTagMode, type TagOperationResponse } from "../lib/galleryApi";
import "./GalleryBrowser.css";

function parseTags(value: string): string[] {
  return [...new Set(value.split(/[,、，]/).map(tag => tag.trim()).filter(Boolean))];
}

export function GalleryBulkBar({ assetIds, clearSelection, done }: {
  assetIds: string[];
  clearSelection: () => void;
  done: (result: TagOperationResponse) => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<BulkTagMode>("add_remove");
  const [add, setAdd] = useState("");
  const [remove, setRemove] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (!node.open) node.showModal();
    return () => { if (node.open) node.close(); };
  }, []);

  const count = assetIds.length;
  const addTags = parseTags(add);
  const removeTags = parseTags(remove);
  const invalid = mode === "add_remove" && !addTags.length && !removeTags.length
    || mode === "replace" && !addTags.length;
  const summary = mode === "clear"
    ? t("選択した{count}件のタグをすべて解除します。", { count })
    : mode === "replace"
      ? t("選択した{count}件のタグを「{tags}」に置き換えます。", { count, tags: addTags.join(", ") })
      : t("選択した{count}件に「{add}」を追加し、「{remove}」を削除します。", {
        count, add: addTags.join(", ") || t("なし"), remove: removeTags.join(", ") || t("なし"),
      });

  async function execute() {
    if (invalid || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await bulkUpdateGalleryTags(assetIds, { mode, add: addTags, remove: removeTags });
      done(result);
      clearSelection();
      if (dialog.current?.open) dialog.current.close();
    } catch {
      setError(t("タグを一括更新できませんでした。もう一度お試しください。"));
      setBusy(false);
    }
  }

  return <>
    <div className="gallery-bulkbar" role="region" aria-label={t("一括操作")}>
      <strong aria-live="polite">{t("{count} 件選択中", { count })}</strong>
      <button type="button" className="primary-button" onClick={() => dialog.current?.showModal()}>
        {t("タグを一括編集")}
      </button>
      <button type="button" className="secondary-button" onClick={clearSelection}>{t("選択を解除")}</button>
    </div>
    <dialog ref={dialog} className="gallery-editor" aria-labelledby="bulk-heading"
      onCancel={event => busy ? event.preventDefault() : dialog.current?.close()}>
      <form onSubmit={event => { event.preventDefault(); void execute(); }}>
        <h2 id="bulk-heading">{t("タグを一括編集")}</h2>
        <label className="field-group">
          <span>{t("操作")}</span>
          <select value={mode} disabled={busy} onChange={event => setMode(event.target.value as BulkTagMode)}>
            <option value="add_remove">{t("タグを追加・削除")}</option>
            <option value="replace">{t("指定タグに置換")}</option>
            <option value="clear">{t("未分類に戻す")}</option>
          </select>
        </label>
        {mode !== "clear" && <label className="field-group">
          <span>{mode === "replace" ? t("置換後のタグ") : t("追加するタグ")}</span>
          <input autoComplete="off" value={add} disabled={busy} onChange={event => setAdd(event.target.value)} />
        </label>}
        {mode === "add_remove" && <label className="field-group">
          <span>{t("削除するタグ")}</span>
          <input autoComplete="off" value={remove} disabled={busy} onChange={event => setRemove(event.target.value)} />
        </label>}
        <p className="gallery-confirm">{summary}</p>
        {error && <p role="alert">{error}</p>}
        <div className="gallery-actions">
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => dialog.current?.close()}>{t("キャンセル")}</button>
          <button className="primary-button" disabled={busy || invalid}>
            {busy ? t("更新中…") : t("{count}件を更新", { count })}
          </button>
        </div>
      </form>
    </dialog>
  </>;
}
