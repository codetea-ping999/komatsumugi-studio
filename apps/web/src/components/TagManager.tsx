import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import {
  deleteGalleryTags, mergeGalleryTags, renameGalleryTag, type TagOperationResponse,
} from "../lib/galleryApi";
import type { TagFilterChange } from "../lib/galleryViews";
import "./GalleryBrowser.css";

type Operation = "rename" | "merge" | "delete";
const prefixes = [
  { key: "all", label: "すべてのタグ", test: () => true },
  { key: "character", label: "キャラクター", test: (tag: string) => tag.startsWith("character:") },
  { key: "category", label: "カテゴリ", test: (tag: string) => tag.startsWith("category:") },
  { key: "free", label: "自由タグ", test: (tag: string) => !tag.includes(":") },
];

export function TagManager({ counts, done }: {
  counts: Record<string, number>;
  done: (result: TagOperationResponse, change: TagFilterChange) => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [operation, setOperation] = useState<Operation>("rename");
  const [keyword, setKeyword] = useState("");
  const [prefix, setPrefix] = useState("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [renameTo, setRenameTo] = useState("");
  const [mergeTo, setMergeTo] = useState("");
  const [preview, setPreview] = useState<TagOperationResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const node = dialog.current;
    return () => { if (node?.open) node.close(); };
  }, []);

  const filter = prefixes.find(item => item.key === prefix)!;
  const visible = Object.entries(counts)
    .filter(([tag]) => filter.test(tag) && tag.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase()))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  function toggle(tag: string) {
    setSelected(current => current.includes(tag) ? current.filter(item => item !== tag) : [...current, tag]);
    setPreview(null);
  }

  function invalid(): boolean {
    if (!selected.length) return true;
    if (operation === "rename") return selected.length !== 1 || !renameTo.trim();
    if (operation === "merge") return !mergeTo.trim();
    return false;
  }

  async function run(dryRun: boolean) {
    if (busy || invalid() || (!dryRun && (!preview?.dry_run || preview.operation !== operation))) return;
    if (dryRun) setPreview(null);
    setBusy(true);
    setError("");
    try {
      const change: TagFilterChange = operation === "delete"
        ? { operation, sourceTags: [...selected] }
        : { operation, sourceTags: [...selected], targetTag: (operation === "rename" ? renameTo : mergeTo).trim() };
      let result: TagOperationResponse;
      if (operation === "rename") {
        result = await renameGalleryTag(selected[0], renameTo.trim(), dryRun);
      } else if (operation === "merge") {
        result = await mergeGalleryTags(selected, mergeTo.trim(), dryRun);
      } else {
        result = await deleteGalleryTags(selected, dryRun);
      }
      if (result.operation !== operation || result.dry_run !== dryRun) {
        throw new Error("Unexpected tag operation response");
      }
      setPreview(result);
      if (!dryRun) {
        done(result, change);
        setSelected([]);
        setRenameTo("");
        setMergeTo("");
        dialog.current?.close();
      }
    } catch {
      setError(t("タグ操作に失敗しました。条件（同じ分類・上限）を確認してください。"));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="secondary-button" aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}>{t("タグを管理")}</button>
    <dialog ref={dialog} className="gallery-editor gallery-editor--wide" aria-labelledby="tag-manager-heading"
      onCancel={event => busy ? event.preventDefault() : dialog.current?.close()}>
      <form onSubmit={event => event.preventDefault()}>
        <div className="gallery-actions">
          <h2 id="tag-manager-heading">{t("タグを管理")}</h2>
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => dialog.current?.close()}>{t("閉じる")}</button>
        </div>
        <label className="field-group">
          <span>{t("操作")}</span>
          <select value={operation} disabled={busy} onChange={event => {
            setOperation(event.target.value as Operation);
            setSelected([]);
            setPreview(null);
          }}>
            <option value="rename">{t("名前を変更")}</option>
            <option value="merge">{t("複数のタグを統合")}</option>
            <option value="delete">{t("削除")}</option>
          </select>
        </label>
        <div className="gallery-chips">
          <input type="search" value={keyword} placeholder={t("タグを検索")}
            onChange={event => setKeyword(event.target.value)} aria-label={t("タグを検索")} />
          <select value={prefix} onChange={event => setPrefix(event.target.value)} aria-label={t("分類")}>
            {prefixes.map(item => <option key={item.key} value={item.key}>{t(item.label)}</option>)}
          </select>
        </div>
        <div className="gallery-tag-manager-list" role="group" aria-label={t("タグ一覧")}>
          {visible.map(([tag, count]) => <label key={tag} className="gallery-tag-row">
            <input type="checkbox" checked={selected.includes(tag)} disabled={busy} onChange={() => toggle(tag)} />
            <span>{tag}</span><small>{count}</small>
          </label>)}
          {!visible.length && <p className="gallery-hint">{t("条件に合うタグがありません。")}</p>}
        </div>
        {operation === "rename" && <label className="field-group">
          <span>{t("変更後のタグ")}</span>
          <input autoComplete="off" value={renameTo} disabled={busy} onChange={event => {
            setRenameTo(event.target.value);
            setPreview(null);
          }} />
        </label>}
        {operation === "merge" && <label className="field-group">
          <span>{t("統合先のタグ")}</span>
          <input autoComplete="off" value={mergeTo} disabled={busy} onChange={event => {
            setMergeTo(event.target.value);
            setPreview(null);
          }} />
        </label>}
        <p className="gallery-confirm">
          {t("選択: {tags}", { tags: selected.join(", ") || t("なし") })}
          {operation === "rename" && ` → ${renameTo || t("未入力")}`}
          {operation === "merge" && ` → ${mergeTo || t("未入力")}`}
        </p>
        {preview && <p className="gallery-preview" role="status">
          {t("影響件数: {count} 件（{mode}）", {
            count: preview.affected_count,
            mode: preview.dry_run ? t("確認のみ") : t("更新済み"),
          })}
        </p>}
        {error && <p role="alert">{error}</p>}
        <div className="gallery-actions">
          <button type="button" className="secondary-button" disabled={busy || invalid()}
            onClick={() => void run(true)}>{t("影響を確認")}</button>
          <button type="button" className="primary-button danger" disabled={busy || invalid() || !preview?.dry_run || preview.operation !== operation}
            onClick={() => void run(false)}>
            {busy ? t("処理中…") : t("{count}件を実行", { count: preview?.affected_count ?? 0 })}
          </button>
        </div>
      </form>
    </dialog>
  </>;
}
