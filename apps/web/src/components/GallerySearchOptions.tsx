import { useRef, useState } from "react";
import { useT } from "../i18n";

import { defaultOptions, type GroupMode, type SearchOptions } from "../lib/galleryOptions";

const targets = [
  ["all", "すべての項目"], ["exact", "タグ（完全一致）"], ["tag", "タグ（部分一致）"],
  ["prompt", "プロンプト"], ["model", "モデル"],
];

export function GallerySearchOptions({ value, keyword, apply, tagsOnly = false, group, onGroupChange }: {
  value: SearchOptions;
  keyword?: string;
  tagsOnly?: boolean;
  group?: GroupMode;
  onGroupChange?: (group: GroupMode) => void;
  apply: (options: SearchOptions, keyword: string) => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(value);
  const [text, setText] = useState(keyword ?? "");
  const count = Number(!!value.days) + Number(value.order !== "newest") + Number(value.target !== (tagsOnly ? "tag" : "all"));
  return <div className="gallery-options">
    <button type="button" className="secondary-button" aria-haspopup="dialog" onClick={() => {
      setDraft(value);
      setText(keyword ?? "");
      dialog.current?.showModal();
    }}>{t("検索オプション")}{count > 0 && <strong> {count}</strong>}</button>
    <dialog ref={dialog} className="gallery-editor" aria-label={t("検索オプション")}>
      <form onSubmit={event => {
        event.preventDefault();
        dialog.current?.close();
        apply(draft, text);
      }}>
        <div className="gallery-actions">
          <h2>{t("検索オプション")}</h2>
          <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}>{t("閉じる")}</button>
        </div>
        {keyword !== undefined && <>
          <label className="field-group"><span>{t("キーワード")}</span>
            <input type="search" autoComplete="off" maxLength={tagsOnly ? 256 : undefined} value={text} onChange={event => setText(event.target.value)} />
          </label>
          <label className="field-group"><span>{t("検索対象")}</span>
            <select value={draft.target} onChange={event => setDraft({ ...draft, target: event.target.value })}>
              {(tagsOnly ? targets.slice(1, 3) : targets).map(([key, title]) => <option key={key} value={key}>{t(title)}</option>)}
            </select>
          </label>
        </>}
        <label className="field-group"><span>{t("期間")}</span>
          <select value={draft.days} onChange={event => setDraft({ ...draft, days: Number(event.target.value) })}>
            <option value="0">{t("すべての期間")}</option>
            {[1, 7, 30, 90, 365].map(days =>
              <option key={days} value={days}>{t("過去{count}日間", { count: days })}</option>)}
          </select>
        </label>
        <label className="field-group"><span>{t("並び順")}</span>
          <select value={draft.order} onChange={event => setDraft({ ...draft, order: event.target.value })}>
            <option value="newest">{t("新しい順")}</option>
            <option value="oldest">{t("古い順")}</option>
            <option value="updated">{t("更新が新しい順")}</option>
            <option value="rating">{t("評価が高い順")}</option>
            <option value="reuse">{t("再利用が多い順")}</option>
            <option value="export">{t("書き出しが多い順")}</option>
          </select>
        </label>
        {onGroupChange && <label className="field-group"><span>{t("まとめ方")}</span>
          <select value={group ?? "batch"}
            onChange={event => onGroupChange(event.target.value as GroupMode)}>
            {(["batch", "date", "project", "tag", "none"] as GroupMode[]).map(mode =>
              <option key={mode} value={mode}>{t(mode === "batch" ? "まとまり" : mode === "date" ? "日付" : mode === "project" ? "プロジェクト" : mode === "tag" ? "タグ" : "まとめない")}</option>)}
          </select>
        </label>}
        <div className="gallery-actions">
          <button type="button" className="secondary-button" onClick={() => {
            setDraft(tagsOnly ? { ...defaultOptions, target: "tag" } : defaultOptions);
            setText("");
            onGroupChange?.("batch");
          }}>{t("条件をリセット")}</button>
          <button className="primary-button">{t("検索する")}</button>
        </div>
      </form>
    </dialog>
  </div>;
}
