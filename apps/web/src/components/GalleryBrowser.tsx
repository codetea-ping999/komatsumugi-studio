import { GallerySearchOptions } from "./GallerySearchOptions";
import { defaultOptions, orders, targets, type GroupMode, type SearchOptions } from "../lib/galleryOptions";
import { defaultViewState, type GalleryViewState } from "../lib/galleryViews";
import { readRecentTags, rememberRecentTags } from "../lib/recentTags";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useT } from "../i18n";
import { requestJson } from "../studioClient";
import type { GalleryItemResponse } from "../studio";
import type { TagOperationResponse } from "../lib/galleryApi";
import { GalleryPanel } from "./GalleryPanel";
import { GalleryViewer } from "./GalleryViewer";
import { OutputThumbnail } from "./MediaPreview";
import { FavoriteButton, type FavoriteChange } from "./FavoriteButton";
import { GalleryBulkBar } from "./GalleryBulkBar";
import { GalleryViewsPanel } from "./GalleryViewsPanel";
import { TagManager } from "./TagManager";
import { AutoTagRulesPanel } from "./AutoTagRulesPanel";
import "./GalleryBrowser.css";

import { TagChip, TagEditor, TagFilters } from "./GalleryTags";

type Page = {
  items: GalleryItemResponse[];
  total: number;
  tag_counts: Record<string, number>;
  untagged_count: number;
  favorite_count?: number;
  related_counts?: Record<string, number>;
  cover_path?: string | null;
};

type Props = Pick<ComponentProps<typeof GalleryPanel>,
  "mediaLabel" | "projectName" | "selectedAssetId" | "onSelect" | "disabled"> & {
  media: string;
  projectId: string;
  recent: GalleryItemResponse[];
  onSaved: (item: GalleryItemResponse) => void;
  onFavoriteChange: FavoriteChange;
};

const size = 24;

export function GalleryBrowser({ media, projectId, recent, onSaved, onFavoriteChange, ...panel }: Props) {
  const t = useT();
  const top = useRef<HTMLDivElement>(null);
  const [grid, setGrid] = useState(media === "image");
  const [options, setOptions] = useState<SearchOptions>(defaultOptions);
  const [search, setSearch] = useState("");
  const [batch, setBatch] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [untagged, setUntagged] = useState(false);
  const [favorite, setFavorite] = useState(false);
  const [group, setGroup] = useState<GroupMode>("batch");
  const [page, setPage] = useState(0);
  const [viewer, setViewer] = useState<{ items: GalleryItemResponse[]; initial: number }>();
  const [editing, setEditing] = useState<GalleryItemResponse>();
  const [revision, refresh] = useState(0);
  const [result, setResult] = useState<{ query: string; data: Page | null }>();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [scrollRequest, setScrollRequest] = useState(0);
  /** One place turns filters into a query, so a shelf counts exactly what it opens. */
  function browseQuery(state: GalleryViewState, limit: number, offset = 0): string {
    const params = new URLSearchParams({ media_type: media, limit: String(limit), offset: String(offset) });
    if (state.options.days) params.set("days", String(state.options.days));
    if (state.options.order !== "newest") params.set("order", state.options.order);
    if (state.options.target !== "all") params.set("target", state.options.target);
    if (projectId) params.set("project_id", projectId);
    if (state.batch) params.set("batch_id", state.batch);
    if (state.search.trim()) params.set("q", state.search.trim());
    if (state.untagged) params.set("untagged", "true");
    if (state.favorite) params.set("favorite", "true");
    state.tags.forEach(tag => params.append("tag", tag));
    return params.toString();
  }
  const query = browseQuery(viewState(), size, page * size);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      requestJson<Page>("/gallery/browse?" + query, { signal: controller.signal })
        .then(data => {
          if (controller.signal.aborted) return;
          if (page && page * size >= data.total) setPage(Math.max(0, Math.ceil(data.total / size) - 1));
          else setResult({ query, data });
        })
        .catch(() => { if (!controller.signal.aborted) setResult({ query, data: null }); });
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, page, revision, recent]);

  const data = result?.query === query ? result.data : undefined;
  const counts = data?.tag_counts ?? result?.data?.tag_counts ?? {};
  useEffect(() => {
    if (scrollRequest) top.current?.scrollIntoView?.({ block: "start" });
  }, [scrollRequest]);
  function goToPage(next: number) {
    setPage(next);
    setScrollRequest(value => value + 1);
  }
  function filter(next: string[], onlyUntagged = false) {
    goToPage(0);
    setViewer(undefined);
    setTags(next);
    setUntagged(onlyUntagged);
  }

  function viewState(): GalleryViewState {
    return { search, options: { ...options }, tags: [...tags], untagged, favorite, batch, projectId, group };
  }
  function applyView(state: GalleryViewState) {
    setSearch(state.search);
    setOptions({ ...state.options });
    setTags([...state.tags]);
    setUntagged(state.untagged);
    setFavorite(state.favorite);
    setBatch(state.batch);
    setGroup(state.group);
    setViewer(undefined);
    setSelected([]);
    goToPage(0);
  }
  function clearAll() {
    applyView(defaultViewState());
  }
  function toggleSelect(id: string) {
    setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  }
  function selectPage(ids: string[], shouldSelect: boolean) {
    setSelected(current => shouldSelect
      ? [...new Set([...current, ...ids])]
      : current.filter(id => !ids.includes(id)));
  }
  function afterBulk(_result: TagOperationResponse) {
    setSelected([]);
    refresh(n => n + 1);
  }
  function favoriteChanged(assetId: string, next: boolean) {
    const update = (items: GalleryItemResponse[]) =>
      items.map(item => item.asset_id === assetId ? { ...item, favorite: next } : item);
    setResult(current => current?.data
      ? { ...current, data: { ...current.data, items: update(current.data.items) } } : current);
    setViewer(current => current && { ...current, items: update(current.items) });
    onFavoriteChange(assetId, next);
    refresh(n => n + 1);
  }
  function chip(tag: string) {
    return <TagChip key={tag} tag={tag} tags={tags} filter={filter} />;
  }

  const activeFilters: { key: string; label: string; clear: () => void }[] = [
    ...tags.map(tag => ({ key: `tag:${tag}`, label: `#${tag}`, clear: () => filter(tags.filter(item => item !== tag), untagged) })),
    ...(untagged ? [{ key: "untagged", label: t("未分類のみ"), clear: () => filter(tags, false) }] : []),
    ...(favorite ? [{ key: "favorite", label: t("お気に入りのみ"), clear: () => { setFavorite(false); setPage(0); } }] : []),
    ...(search.trim() ? [{ key: "search", label: t("検索: {q}", { q: search.trim() }), clear: () => { setSearch(""); setPage(0); } }] : []),
    ...(options.days ? [{ key: "days", label: t("過去{count}日間", { count: options.days }), clear: () => { setOptions({ ...options, days: 0 }); setPage(0); } }] : []),
    ...(options.order !== "newest" ? [{ key: "order", label: t("並び順: {order}", { order: t(orders.find(([key]) => key === options.order)?.[1] ?? options.order) }), clear: () => { setOptions({ ...options, order: "newest" }); setPage(0); } }] : []),
    ...(options.target !== "all" ? [{ key: "target", label: t("対象: {target}", { target: t(targets.find(([key]) => key === options.target)?.[1] ?? options.target) }), clear: () => { setOptions({ ...options, target: "all" }); setPage(0); } }] : []),
    ...(batch ? [{ key: "batch", label: t("バッチ"), clear: () => { setBatch(null); setPage(0); } }] : []),
  ];

  const controls = <>
    <div ref={top} />
    <GalleryViewsPanel value={viewState()} apply={applyView} queryFor={browseQuery} />
    <TagFilters data={data} counts={counts} tags={tags} untagged={untagged} filter={filter}
      cover={media === "image" && data?.cover_path &&
        <OutputThumbnail mediaType="image" outputPath={data.cover_path} />}>
      <div className="gallery-chips">
        <button type="button" aria-pressed={favorite} onClick={() => { setFavorite(!favorite); goToPage(0); }}>
          {t("お気に入りのみ")} {data?.favorite_count ?? result?.data?.favorite_count}</button>
        <button type="button" aria-pressed={grid} onClick={() => setGrid(true)}>{t("グリッド")}</button>
        <button type="button" aria-pressed={!grid} onClick={() => setGrid(false)}>{t("リスト")}</button>
        <button type="button" aria-pressed={selecting} onClick={() => {
          setSelecting(!selecting);
          setSelected([]);
        }}>{t("選択して一括操作")}</button>
        <TagManager counts={counts} done={afterBulk} />
        <AutoTagRulesPanel media={media} projectId={projectId} refresh={() => refresh(n => n + 1)} />
      </div>
    </TagFilters>
    {activeFilters.length > 0 && <div className="gallery-active-filters" role="group" aria-label={t("適用中の条件")}>
      <strong>{t("適用中:")}</strong>
      {activeFilters.map(item => <button key={item.key} type="button" className="secondary-button secondary-button--chip"
        onClick={item.clear}>{item.label} ×</button>)}
      <button type="button" className="secondary-button secondary-button--chip" onClick={clearAll}>
        {t("すべてクリア")}</button>
    </div>}
    {selecting && selected.length > 0 && <GalleryBulkBar assetIds={selected}
      clearSelection={() => setSelected([])} done={afterBulk} />}
    {viewer && <GalleryViewer {...viewer} close={() => setViewer(undefined)}
      inspect={panel.onSelect} disabled={panel.disabled} renderTag={tag => chip(tag)}
      onFavoriteChange={favoriteChanged} />}
    {editing && <TagEditor tags={editing.tags} title={editing.batch_label || editing.prompt}
      counts={counts} suggestions={readRecentTags()} close={() => setEditing(undefined)} persist={async (tags, signal) => {
        const item = await requestJson<GalleryItemResponse>(`/gallery/${encodeURIComponent(editing.asset_id)}/tags`, {
          method: "PATCH", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tags }),
        });
        if (signal.aborted) return;
        rememberRecentTags(tags);
        setEditing(undefined);
        onSaved(item);
        refresh(n => n + 1);
      }} />}
  </>;

  return <GalleryPanel {...panel} items={data?.items ?? []} total={data?.total}
    selectedIds={selecting ? selected : undefined} onToggleSelect={toggleSelect} onSelectPage={selectPage}
    group={group}
    onSelect={id => {
      if (!grid || media !== "image" || !data) return panel.onSelect(id);
      const initial = data.items.findIndex(item => item.asset_id === id);
      if (initial >= 0) setViewer({ items: data.items, initial });
    }}
    options={<>
      <GallerySearchOptions value={options} keyword={search} group={group}
        onGroupChange={value => { setGroup(value); setPage(0); }}
        apply={(next, text) => {
          setOptions(next);
          setSearch(text);
          setPage(0);
        }} />
    </>}
    grid={grid} controls={controls} search={search}
    onSearchChange={value => { setSearch(value); setPage(0); }}
    activeBatchId={batch} onFilterByBatch={value => { setBatch(value); setPage(0); }}
    renderTags={item => <>
      {!selecting && <FavoriteButton compact item={item} onChange={favoriteChanged} />}
      <div className="gallery-chips gallery-work-tags">
      {item.tags?.slice(0, grid ? 2 : undefined).map(tag => chip(tag))}
      <button type="button" disabled={panel.disabled || selecting} onClick={() => setEditing(item)}>{t("タグを編集")}</button>
      </div>
    </>}
    empty={data === undefined ? <span role="status">{t("読み込み中…")}</span>
      : data === null ? <div role="alert">{t("作品を読み込めませんでした。")}
        <button type="button" className="secondary-button" onClick={() => refresh(n => n + 1)}>{t("再試行")}</button></div>
      : favorite && !(options.days || search || tags.length || batch || untagged)
        ? t("お気に入りはまだありません。作品のハートを押すと、ここに集まります。")
      : options.days || favorite || search || tags.length || batch || untagged ? t("条件に合う作品がありません。") : undefined}
    footer={data && data.total > size && <div className="gallery-actions">
      <button type="button" className="secondary-button" disabled={!page} onClick={() => goToPage(page - 1)}>{t("前へ")}</button>
      <span aria-live="polite">{page + 1} / {Math.ceil(data.total / size)}</span>
      <button type="button" className="secondary-button" disabled={(page + 1) * size >= data.total}
        onClick={() => goToPage(page + 1)}>{t("次へ")}</button>
    </div>} />;
}
