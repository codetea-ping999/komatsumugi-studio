import {
  defaultGroupMode,
  defaultOptions,
  type GroupMode,
  type SearchOptions,
} from "./galleryOptions";

export type GalleryViewState = {
  search: string;
  options: SearchOptions;
  tags: string[];
  /** Explicit tag filters retained after a deletion; never removed implicitly. */
  staleTags?: string[];
  untagged: boolean;
  batch: string | null;
  projectId: string;
  group: GroupMode;
};

export type TagFilterChange =
  | { operation: "rename" | "merge"; sourceTags: string[]; targetTag: string }
  | { operation: "delete"; sourceTags: string[] };

/** Forward confirmed global tag changes without editing any unrelated condition. */
export function forwardTagFilters(state: GalleryViewState, change: TagFilterChange): GalleryViewState {
  const sources = new Set(change.sourceTags);
  const affected = state.tags.filter(tag => sources.has(tag));
  if (!affected.length) return state;
  if (change.operation === "delete") {
    // Dropping a deleted filter would broaden the view. Retain it until explicitly cleared.
    return { ...state, staleTags: [...new Set([...(state.staleTags ?? []), ...affected])] };
  }
  const tags = [...new Set(state.tags.map(tag => sources.has(tag) ? change.targetTag : tag))];
  const staleTags = (state.staleTags ?? []).filter(tag =>
    !sources.has(tag) && tag !== change.targetTag && tags.includes(tag));
  return { ...state, tags, staleTags };
}

export type SavedGalleryView = {
  id: string;
  name: string;
  state: GalleryViewState;
};

export const GALLERY_VIEWS_STORAGE_KEY = "creative-ai-studio.gallery-views.v1";
const GROUP_MODES: GroupMode[] = ["batch", "date", "project", "tag", "none"];

export function makeViewId(): string {
  return `view_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function defaultViewState(): GalleryViewState {
  return {
    search: "",
    options: { ...defaultOptions },
    tags: [],
    untagged: false,
    batch: null,
    projectId: "",
    group: defaultGroupMode,
  };
}

export function defaultSavedViews(): SavedGalleryView[] {
  return [
    {
      id: "preset-untagged",
      name: "未分類",
      state: { ...defaultViewState(), untagged: true },
    },
    {
      id: "preset-recent-7d",
      name: "最近7日",
      state: {
        ...defaultViewState(),
        options: { ...defaultOptions, days: 7 },
      },
    },
  ];
}

function normalizeState(value: unknown): GalleryViewState {
  const base = defaultViewState();
  if (!value || typeof value !== "object") {
    return base;
  }
  const raw = value as Record<string, unknown>;
  const rawOptions =
    raw.options && typeof raw.options === "object"
      ? (raw.options as Record<string, unknown>)
      : {};
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((tag): tag is string => typeof tag === "string") : [];
  const staleTags = Array.isArray(raw.staleTags)
    ? [...new Set(raw.staleTags.filter((tag): tag is string => typeof tag === "string" && tags.includes(tag)))]
    : [];
  return {
    search: typeof raw.search === "string" ? raw.search : "",
    options: {
      days: typeof rawOptions.days === "number" ? rawOptions.days : 0,
      order: typeof rawOptions.order === "string" ? rawOptions.order : "newest",
      target: typeof rawOptions.target === "string" ? rawOptions.target : "all",
    },
    tags,
    staleTags,
    untagged: raw.untagged === true,
    batch: typeof raw.batch === "string" ? raw.batch : null,
    projectId: typeof raw.projectId === "string" ? raw.projectId : "",
    group: GROUP_MODES.includes(raw.group as GroupMode)
      ? (raw.group as GroupMode)
      : defaultGroupMode,
  };
}

export function loadSavedViews(fallback = defaultSavedViews()): SavedGalleryView[] {
  try {
    const raw = window.localStorage.getItem(GALLERY_VIEWS_STORAGE_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as { views?: unknown };
    if (!Array.isArray(parsed.views)) {
      return fallback;
    }
    const views: SavedGalleryView[] = [];
    for (const entry of parsed.views) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.id !== "string" || typeof item.name !== "string") continue;
      if (!item.name.trim()) continue;
      views.push({
        id: item.id,
        name: item.name.trim(),
        state: normalizeState(item.state),
      });
    }
    return views;
  } catch {
    return fallback;
  }
}

export function persistSavedViews(views: SavedGalleryView[]): void {
  try {
    window.localStorage.setItem(
      GALLERY_VIEWS_STORAGE_KEY,
      JSON.stringify({ version: 1, views }),
    );
  } catch {
    // Private windows may refuse storage; the views remain for this session.
  }
}

/** Human-readable summary of a saved view's filters, for chips and previews. */
export function describeViewState(
  state: GalleryViewState,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  const parts: string[] = [];
  if (state.search.trim()) parts.push(t("検索: {q}", { q: state.search.trim() }));
  if (state.tags.length) parts.push(state.tags.join(" · "));
  if (state.staleTags?.length) parts.push(t("削除されたタグの条件を保持中: {tags}", { tags: state.staleTags.join(", ") }));
  if (state.untagged) parts.push(t("未分類のみ"));
  if (state.options.days) parts.push(t("過去{count}日間", { count: state.options.days }));
  if (state.options.order !== "newest") {
    const order = state.options.order;
    parts.push(t("並び順: {order}", {
      order: t(order === "oldest" ? "古い順" : order === "updated" ? "更新が新しい順"
        : order === "rating" ? "評価が高い順" : order === "reuse" ? "再利用が多い順" : "書き出しが多い順"),
    }));
  }
  if (state.options.target !== "all") parts.push(t("対象: {target}", { target: state.options.target }));
  if (state.batch) parts.push(t("バッチ"));
  if (state.projectId) parts.push(t("プロジェクト"));
  if (state.group !== "batch") parts.push(t("グループ: {group}", { group: t(state.group) }));
  return parts.length ? parts.join(" / ") : t("すべて表示");
}

export function sameViewState(a: GalleryViewState, b: GalleryViewState): boolean {
  return (
    a.search === b.search &&
    a.options.days === b.options.days &&
    a.options.order === b.options.order &&
    a.options.target === b.options.target &&
    a.untagged === b.untagged &&
    a.batch === b.batch &&
    a.projectId === b.projectId &&
    a.group === b.group &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, index) => tag === b.tags[index]) &&
    (a.staleTags ?? []).length === (b.staleTags ?? []).length &&
    (a.staleTags ?? []).every((tag, index) => tag === (b.staleTags ?? [])[index])
  );
}
