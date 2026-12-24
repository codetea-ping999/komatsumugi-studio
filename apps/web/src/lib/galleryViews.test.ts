import { afterEach, expect, it } from "vitest";
import {
  defaultViewState, describeViewState, forwardTagFilters, GALLERY_VIEWS_STORAGE_KEY,
  loadSavedViews, persistSavedViews,
} from "./galleryViews";

const base = {
  ...defaultViewState(), tags: ["A", "D", "B"], staleTags: ["D"],
  search: "fixture", projectId: "p", batch: "b", group: "date" as const,
  options: { days: 14, order: "oldest", target: "prompt" },
};

afterEach(() => window.localStorage.removeItem(GALLERY_VIEWS_STORAGE_KEY));

it("forwards only renamed tag filters while preserving other state", () => {
  const next = forwardTagFilters(base, { operation: "rename", sourceTags: ["A"], targetTag: "B" });
  expect(next).toEqual({ ...base, tags: ["B", "D"], staleTags: ["D"] });
  expect(base.tags).toEqual(["A", "D", "B"]);
});

it("deduplicates merged filters and clears their stale markers", () => {
  expect(forwardTagFilters(base, { operation: "merge", sourceTags: ["A", "D"], targetTag: "B" }))
    .toEqual({ ...base, tags: ["B"], staleTags: [] });
});

it("retains deleted filters instead of broadening the query", () => {
  const next = forwardTagFilters(base, { operation: "delete", sourceTags: ["A", "unknown"] });
  expect(next).toEqual({ ...base, staleTags: ["D", "A"] });
  expect(describeViewState(next, (key, vars) => key.replace("{tags}", String(vars?.tags ?? ""))))
    .toContain("削除されたタグの条件を保持中: D, A");
  persistSavedViews([{ id: "a", name: "chosen", state: next }]);
  expect(loadSavedViews()[0].state).toEqual(next);
});

it("does not touch unrelated views and ignores malformed stale markers on reload", () => {
  expect(forwardTagFilters(base, { operation: "rename", sourceTags: ["unknown"], targetTag: "B" })).toBe(base);
  window.localStorage.setItem(GALLERY_VIEWS_STORAGE_KEY, JSON.stringify({
    views: [{ id: "a", name: "fixture", state: { ...base, staleTags: ["D", "D", "unknown", 2] } }],
  }));
  expect(loadSavedViews()[0].state.staleTags).toEqual(["D"]);
});
