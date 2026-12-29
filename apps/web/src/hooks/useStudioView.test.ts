import { describe, expect, it } from "vitest";
import { parseStudioViewHash, parseWorkHash, viewHref, workHref } from "./useStudioView";

describe("parseStudioViewHash", () => {
  it("reads each screen from the hash", () => {
    expect(parseStudioViewHash("#/story")).toBe("story");
    expect(parseStudioViewHash("#compare")).toBe("compare");
    expect(parseStudioViewHash("#/setup/models")).toBe("setup");
  });

  it("falls back to create for an empty or unknown hash", () => {
    expect(parseStudioViewHash("")).toBe("create");
    expect(parseStudioViewHash("#/")).toBe("create");
    expect(parseStudioViewHash("#/gallery")).toBe("create");
  });

  it("round-trips through viewHref", () => {
    expect(parseStudioViewHash(viewHref("compare"))).toBe("compare");
  });
});

describe("parseWorkHash", () => {
  it("round-trips a work and stays on the library screen", () => {
    expect(parseWorkHash(workHref("asset/1"))).toBe("asset/1");
    expect(parseStudioViewHash(workHref("asset/1"))).toBe("library");
  });

  it("is empty for the list and for a broken address", () => {
    expect(parseWorkHash("#/library")).toBeNull();
    expect(parseWorkHash("#/library/work/%E0%A4%A")).toBeNull();
  });
});
