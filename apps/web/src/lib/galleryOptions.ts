export type SearchOptions = { days: number; order: string; target: string };
export type GroupMode = "batch" | "date" | "project" | "tag" | "none";
export const defaultOptions: SearchOptions = { days: 0, order: "newest", target: "all" };
export const defaultGroupMode: GroupMode = "batch";
