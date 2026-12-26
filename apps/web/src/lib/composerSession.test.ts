import { afterEach, describe, expect, it } from "vitest";
import { defaultSubmitValues } from "../studio";
import { readStoredDrafts, readStoredProjectId, storeDrafts, storeProjectId } from "./composerSession";

const KEY = "creative-ai-studio.composer-drafts.v1";

describe("composer drafts", () => {
  afterEach(() => window.localStorage.clear());

  it("remembers the chosen project until it is cleared", () => {
    storeProjectId("project_1");
    expect(readStoredProjectId()).toBe("project_1");
    storeProjectId("");
    expect(readStoredProjectId()).toBe("");
  });

  it("restores what was typed, per media type", () => {
    storeDrafts(
      {
        ...defaultSubmitValues,
        video: { ...defaultSubmitValues.video, prompt: "夕暮れの海辺", seed: 42 },
      },
      defaultSubmitValues,
    );
    const drafts = readStoredDrafts(defaultSubmitValues);
    expect(drafts.video).toEqual({
      ...defaultSubmitValues.video,
      prompt: "夕暮れの海辺",
      seed: 42,
    });
    expect(drafts.image).toEqual(defaultSubmitValues.image);
  });

  it("stores only what differs, so new defaults still reach untouched fields", () => {
    storeDrafts(
      { ...defaultSubmitValues, image: { ...defaultSubmitValues.image, prompt: "花" } },
      defaultSubmitValues,
    );
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? "")).toEqual({
      image: { prompt: "花" },
      audio: {},
      video: {},
      "3d": {},
    });
  });

  it.each(["not json", "null", "[]", '{"image":5}'])("ignores broken storage: %s", (raw) => {
    window.localStorage.setItem(KEY, raw);
    expect(readStoredDrafts(defaultSubmitValues)).toEqual(defaultSubmitValues);
  });

  it("drops values of the wrong type and unknown fields", () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ image: { width: "wide", prompt: "花", extra: 1, mediaType: "video" } }),
    );
    expect(readStoredDrafts(defaultSubmitValues).image).toEqual({
      ...defaultSubmitValues.image,
      prompt: "花",
    });
  });
});
