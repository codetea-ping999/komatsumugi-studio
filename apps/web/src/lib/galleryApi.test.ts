import { beforeEach, expect, it, vi } from "vitest";
import { requestJson } from "../studioClient";
import {
  applyAutoTagRules, bulkUpdateGalleryTags, deleteGalleryTags, getAutoTagRules,
  mergeGalleryTags, putAutoTagRules, renameGalleryTag,
} from "./galleryApi";

vi.mock("../studioClient", () => ({ requestJson: vi.fn() }));
const request = vi.mocked(requestJson);

beforeEach(() => vi.resetAllMocks());

it("sends the bulk tag payload with the selected asset ids and mode", async () => {
  request.mockResolvedValue({ operation: "bulk", affected_count: 2 } as never);
  await bulkUpdateGalleryTags(["a", "b"], { add: ["x"], remove: ["y"], mode: "add_remove" });
  expect(request).toHaveBeenCalledWith("/gallery/tags/bulk", expect.objectContaining({
    method: "PATCH",
    body: JSON.stringify({ asset_ids: ["a", "b"], add: ["x"], remove: ["y"], mode: "add_remove" }),
  }));
});

it("sends rename, merge and delete requests with dry-run flags", async () => {
  request.mockResolvedValue({} as never);
  await renameGalleryTag("old", "new", true);
  await mergeGalleryTags(["a", "b"], "target", false);
  await deleteGalleryTags(["a"], true);
  expect(request).toHaveBeenNthCalledWith(1, "/gallery/tags/rename", expect.objectContaining({
    method: "POST", body: JSON.stringify({ old_tag: "old", new_tag: "new", dry_run: true }),
  }));
  expect(request).toHaveBeenNthCalledWith(2, "/gallery/tags/merge", expect.objectContaining({
    method: "POST", body: JSON.stringify({ source_tags: ["a", "b"], target_tag: "target", dry_run: false }),
  }));
  expect(request).toHaveBeenNthCalledWith(3, "/gallery/tags/delete", expect.objectContaining({
    method: "POST", body: JSON.stringify({ tags: ["a"], dry_run: true }),
  }));
});

it("reads, saves and applies deterministic auto-tag rules", async () => {
  const rule = { id: "r1", name: "media", enabled: true, field: "media_type" as const, match: "", tag_template: "media:{value}" };
  request.mockResolvedValueOnce({ rules: [rule] }).mockResolvedValueOnce({ rules: [rule] })
    .mockResolvedValueOnce({ dry_run: true, matched_count: 3, updated_count: 0 });
  expect((await getAutoTagRules()).rules).toEqual([rule]);
  await putAutoTagRules([rule]);
  expect(request).toHaveBeenNthCalledWith(2, "/gallery/auto-tags/rules", expect.objectContaining({
    method: "PUT", body: JSON.stringify({ rules: [rule] }),
  }));
  const applied = await applyAutoTagRules({ dry_run: true, media_type: "image" });
  expect(applied.matched_count).toBe(3);
  expect(request).toHaveBeenNthCalledWith(3, "/gallery/auto-tags/apply", expect.objectContaining({
    method: "POST", body: JSON.stringify({ dry_run: true, media_type: "image" }),
  }));
});
