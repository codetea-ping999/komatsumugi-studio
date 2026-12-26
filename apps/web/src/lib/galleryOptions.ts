export type SearchOptions = { days: number; order: string; target: string };
export type GroupMode = "batch" | "date" | "project" | "tag" | "none";
export const defaultOptions: SearchOptions = { days: 0, order: "newest", target: "all" };
export const defaultGroupMode: GroupMode = "batch";

/** Search targets and sort orders as [value, label]. */
export const targets = [
  ["all", "すべての項目"], ["exact", "タグ（完全一致）"], ["tag", "タグ（部分一致）"],
  ["prompt", "プロンプト"], ["model", "モデル"],
];
export const orders = [
  ["newest", "新しい順"], ["oldest", "古い順"], ["updated", "更新が新しい順"],
  ["rating", "評価が高い順"], ["reuse", "再利用が多い順"], ["export", "書き出しが多い順"],
];
