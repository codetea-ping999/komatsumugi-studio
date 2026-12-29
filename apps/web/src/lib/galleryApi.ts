import type { GalleryItemResponse } from "../studio";
import { requestJson } from "../studioClient";

/** Tag operation result shared by bulk update, rename, merge and delete. */
export type TagOperationResponse = {
  operation: "bulk" | "rename" | "merge" | "delete";
  dry_run: boolean;
  affected_count: number;
  updated_count: number;
  affected_asset_ids: string[];
};

export type BulkTagMode = "add_remove" | "replace" | "clear";

/** Deterministic auto-tag rule (mirrors core/auto_tags.py). */
export type AutoTagRule = {
  id: string;
  name: string;
  enabled: boolean;
  field: "media_type" | "model_id" | "project_id" | "prompt_contains";
  match: string;
  tag_template: string;
};

export type AutoTagRulesPayload = { rules: AutoTagRule[] };

export type AutoTagApplyRequest = {
  dry_run?: boolean;
  asset_ids?: string[];
  media_type?: string;
  project_id?: string;
};

export type AutoTagApplyResponse = {
  dry_run: boolean;
  matched_count: number;
  updated_count: number;
  matched_asset_ids: string[];
  added_tag_counts: Record<string, number>;
};

function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return requestJson<T>(path, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function bulkUpdateGalleryTags(
  assetIds: string[],
  options: { add?: string[]; remove?: string[]; mode?: BulkTagMode },
  signal?: AbortSignal,
): Promise<TagOperationResponse> {
  return requestJson<TagOperationResponse>("/gallery/tags/bulk", {
    method: "PATCH",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      asset_ids: assetIds,
      add: options.add ?? [],
      remove: options.remove ?? [],
      mode: options.mode ?? "add_remove",
    }),
  });
}

export function renameGalleryTag(
  oldTag: string,
  newTag: string,
  dryRun: boolean,
  signal?: AbortSignal,
): Promise<TagOperationResponse> {
  return post("/gallery/tags/rename", { old_tag: oldTag, new_tag: newTag, dry_run: dryRun }, signal);
}

export function mergeGalleryTags(
  sourceTags: string[],
  targetTag: string,
  dryRun: boolean,
  signal?: AbortSignal,
): Promise<TagOperationResponse> {
  return post("/gallery/tags/merge",
    { source_tags: sourceTags, target_tag: targetTag, dry_run: dryRun }, signal);
}

export function deleteGalleryTags(
  tags: string[],
  dryRun: boolean,
  signal?: AbortSignal,
): Promise<TagOperationResponse> {
  return post("/gallery/tags/delete", { tags, dry_run: dryRun }, signal);
}

export function getAutoTagRules(signal?: AbortSignal): Promise<AutoTagRulesPayload> {
  return requestJson<AutoTagRulesPayload>("/gallery/auto-tags/rules", { signal });
}

export function putAutoTagRules(
  rules: AutoTagRule[],
  signal?: AbortSignal,
): Promise<AutoTagRulesPayload> {
  return requestJson<AutoTagRulesPayload>("/gallery/auto-tags/rules", {
    method: "PUT",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rules }),
  });
}

export function applyAutoTagRules(
  payload: AutoTagApplyRequest,
  signal?: AbortSignal,
): Promise<AutoTagApplyResponse> {
  return post("/gallery/auto-tags/apply", payload, signal);
}

export function saveWorkTags(
  assetId: string,
  tags: string[],
  signal: AbortSignal,
): Promise<GalleryItemResponse> {
  return requestJson<GalleryItemResponse>(`/gallery/${encodeURIComponent(assetId)}/tags`, {
    method: "PATCH",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tags }),
  });
}
