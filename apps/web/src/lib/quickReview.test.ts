import { describe, expect, it } from "vitest";
import { buildQuickReviewPrompt } from "./quickReview";

describe("quick review prompt", () => {
  it("adds instructions only for models that can follow them", () => {
    expect(buildQuickReviewPrompt("灯台", ["composition"], "sdxl")).not.toBe("灯台");
    expect(buildQuickReviewPrompt("灯台", ["composition"], "storyboard-video")).toBe("灯台");
    expect(buildQuickReviewPrompt("立方体", ["composition"], "procedural-mesh")).toBe("立方体");
    expect(buildQuickReviewPrompt("固定人物", ["subject_shape"], "gnm-body-preview")).toBe("固定人物");
  });
});
