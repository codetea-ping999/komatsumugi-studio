import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBackdropClose } from "../hooks/useBackdropClose";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { useT } from "../i18n";
import { groupOf, groups, tagLabel } from "../lib/tagGroups";
import "./GalleryBrowser.css";

export function TagEditor({ tags: initial, title, counts, suggestions = [], close, persist }: {
  tags?: string[];
  title: string;
  counts: Record<string, number>;
  suggestions?: string[];
  close: () => void;
  persist: (tags: string[], signal: AbortSignal) => Promise<void>;
}) {
  const pending = useRef<AbortController | null>(null);
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved] = useState(() => groups.map(group =>
    (initial ?? []).filter(tag => groupOf(tag) === group).map(tagLabel).join(", ")));
  const [fields, setFields] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const backdrop = useBackdropClose(() => {
    if (busy) return;
    if (fields.every((field, i) => field === saved[i])) close();
    // A stray press must not throw away typed tags.
    else setError(t("変更したタグはまだ保存していません。「タグを保存」か「キャンセル」を押してください。"));
  });
  useReturnFocus();
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => { pending.current?.abort(); node.close(); };
  }, []);

  function change(index: number, value: string) {
    setFields(fields.map((field, i) => i === index ? value : field));
  }

  const values = fields.map(field => field.split(/[,、，]/).map(name => name.trim()).filter(Boolean));
  async function save() {
    const tags = [...new Set(groups.flatMap(({ prefix }, i) => values[i].map(name => prefix + name)))];
    if (tags.length > 32 || tags.some(tag => [...tag].length > 80)) {
      setError(t("タグは合計32個まで、キャラクター名は70文字、カテゴリ名は71文字、自由タグは80文字までです。"));
      return;
    }
    if (values[2].some(name => groupOf(name).prefix)) {
      setError(t("自由タグの先頭に character: や category: は使えません。"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      pending.current = new AbortController();
      await persist(tags, pending.current.signal);
    } catch {
      setError(t("タグを保存できませんでした。もう一度お試しください。"));
      setBusy(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="tag-heading" className="gallery-editor"
    onCancel={event => busy ? event.preventDefault() : close()} {...backdrop}>
    <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <h2 id="tag-heading">{t("タグを編集")}</h2>
      <p>{title}</p>
      <span>{t("複数のタグは読点（、）で区切ります。空欄にすると解除できます。")}</span>
      {groups.map((group, i) => <div key={group.prefix}>
        <label className="field-group">
          <span>{t(group.title)}</span>
          <input autoComplete="off" value={fields[i]} disabled={busy} onChange={event => change(i, event.target.value)} />
        </label>
        <div className="gallery-chips">
          {[...new Set([...suggestions, ...Object.keys(counts)])]
            .filter(tag => groupOf(tag) === group && !values[i].includes(tagLabel(tag)))
            .slice(0, 8).map(tag => <button type="button" key={tag} disabled={busy}
              title={suggestions.includes(tag) ? t("最近使ったタグ") : undefined}
              onClick={() => change(i, [...values[i], tagLabel(tag)].join(", "))}>+ {tagLabel(tag)}</button>)}
        </div>
      </div>)}
      {error && <p role="alert">{error}</p>}
      <div className="gallery-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={close}>{t("キャンセル")}</button>
        <button className="primary-button" disabled={busy}>{busy ? t("保存中…") : t("タグを保存")}</button>
      </div>
    </form>
  </dialog>;
}

export function TagChip({ tag, count, tags, filter }: {
  tag: string;
  count?: number;
  tags: string[];
  filter: (tags: string[]) => void;
}) {
    const t = useT();
    const active = tags.includes(tag);
    return <button key={tag} type="button" aria-pressed={active}
      aria-label={t(groupOf(tag).title) + " · " + tagLabel(tag)}
      title={t(groupOf(tag).title) + " · " + tagLabel(tag)}
      onClick={() => filter(active ? tags.filter(value => value !== tag) : [...tags, tag])}>
      {active ? "✓ " : "#"}{tagLabel(tag)} {count !== undefined && <small>{count}</small>}
    </button>;
  }

export function TagFilters({ data, tags, untagged, counts, filter, cover, children }: {
  data?: { total: number; untagged_count?: number; related_counts?: Record<string, number> } | null;
  tags: string[];
  untagged: boolean;
  counts: Record<string, number>;
  filter: (tags: string[], untagged?: boolean) => void;
  cover?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const available = [...new Set([...Object.keys(counts), ...tags])];
  function chip(tag: string, count: number) {
    return <TagChip key={tag} tag={tag} count={count} tags={tags} filter={filter} />;
  }
  const grouped = groups.map(group => available.filter(tag => groupOf(tag) === group));
  const related = Object.entries(data?.related_counts ?? {});
  return <>
    {tags.length > 0 && <div className="gallery-topic">
      {cover}
      <div>
        <h3>{tags.map(tag => "#" + tagLabel(tag)).join(" · ")}</h3>
        {data && <strong>{t("{count} 件", { count: data.total })}</strong>}
      </div>
    </div>}
    {related.length > 0 && <div className="gallery-related">
      <strong>{t("関連タグ")}</strong>
      <div className="gallery-chips">{related.map(([tag, count]) => chip(tag, count))}</div>
    </div>}
    <div className="gallery-actions">
      <div className="gallery-chips">
        <button type="button" aria-pressed={!tags.length && !untagged} onClick={() => filter([])}>{t("すべて表示")}</button>
        <button type="button" aria-pressed={untagged} onClick={() => filter([], !untagged)}>
          {t("未分類")} {data?.untagged_count}
        </button>
        {grouped.some(list => list.length > 8) && <button type="button" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>{expanded ? t("折りたたむ") : t("全タグを表示")}</button>}
      </div>
      {children}
    </div>
    <div className={expanded ? "gallery-ribbon is-expanded" : "gallery-ribbon"}>
    {groups.map((group, i) => grouped[i].length > 0 && <div className="gallery-tag-line" key={group.prefix}
      role="group" aria-label={t(group.title)}>
      <strong>{t(group.title)}</strong>
      <div className="gallery-chips">{grouped[i].map((tag, index) =>
        (expanded || index < 8 || tags.includes(tag)) && chip(tag, counts[tag] ?? 0))}</div>
    </div>)}
    </div>
    {data && !available.length && data.total > 0 &&
      <p className="gallery-hint">{t("作品の「タグを編集」からキャラクターやカテゴリを登録できます。")}</p>}
  </>;
}
