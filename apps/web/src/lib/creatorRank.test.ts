import { afterEach, describe, expect, it, vi } from "vitest";
import {
  creatorRank,
  creatorTitles,
  limitBreaks,
  MAX_LEVEL,
  rankNews,
  readRankMark,
  worksForLevel,
  writeRankMark,
} from "./creatorRank";
import { en } from "../i18n/en";

const allKinds = [10, 10, 10, 10];

describe("creatorRank", () => {
  it("starts at level 1 with nothing made", () => {
    expect(creatorRank(0)).toMatchObject({
      level: 1,
      cap: 30,
      title: "見習いクリエイター",
      remaining: 1,
      progress: 0,
      trial: null,
    });
  });

  it("asks for more works at every level up to 90 and ends at 999", () => {
    for (let level = 2; level <= MAX_LEVEL; level += 1) {
      expect(worksForLevel(level)).toBeGreaterThan(worksForLevel(level - 1));
    }
    expect(worksForLevel(90)).toBe(1000);
    expect(worksForLevel(999)).toBe(10000);
  });

  it("never lowers a level or changes a title earned under the old top of 7", () => {
    const old = [
      [0, "見習いクリエイター"],
      [3, "駆け出しの演出家"],
      [10, "術式を編む者"],
      [25, "夕焼けの絵師"],
      [50, "工房の主"],
      [100, "物語を統べる者"],
      [200, "伝説の創造主"],
    ] as const;
    for (let count = 0; count <= 250; count += 1) {
      const oldLevel = old.filter(([minimum]) => count >= minimum).length;
      // Even with a single medium, so every limit break is still ahead.
      const rank = creatorRank(count, [count]);
      expect(rank.level).toBeGreaterThanOrEqual(oldLevel);
      expect(rank.title).toBe(old[oldLevel - 1][1]);
    }
  });

  it("waits at a cap, then releases the banked levels", () => {
    const capped = creatorRank(200, [198, 2]);
    expect(capped).toMatchObject({
      level: 30,
      cap: 30,
      breaks: 0,
      remaining: 0,
      progress: 0.5,
      trial: { kinds: 2, works: 3, done: 1 },
    });
    const broken = creatorRank(201, [198, 3]);
    expect(broken).toMatchObject({ level: capped.bankedLevel, cap: 60, breaks: 1, trial: null });
    expect(broken.level).toBeGreaterThan(30);
  });

  it("does not spend a break before its cap is reached", () => {
    expect(creatorRank(40, allKinds)).toMatchObject({ breaks: 0, cap: 30 });
  });

  it("opens 999 after the last break and stops there", () => {
    expect(creatorRank(1000, [970, 10, 10])).toMatchObject({ level: 90, breaks: 2, cap: 90 });
    expect(creatorRank(1000, allKinds)).toMatchObject({ level: 90, breaks: 3, cap: 999, trial: null });
    expect(creatorRank(50000, allKinds)).toMatchObject({
      level: 999,
      title: "無限の創造主",
      nextTitle: null,
      remaining: 0,
      progress: 1,
    });
    expect(limitBreaks[limitBreaks.length - 1].cap).toBe(90);
  });

  it("treats bad input as zero", () => {
    expect(creatorRank(Number.NaN).level).toBe(1);
    expect(creatorRank(-4).level).toBe(1);
  });

  it("has an English title for each title", () => {
    expect(creatorTitles.filter((entry) => !(entry.title in en))).toEqual([]);
  });
});

describe("rank news", () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("announces the new top once, and only past the old one", () => {
    expect(rankNews(null, creatorRank(3))).toBeNull();
    const rank = creatorRank(200, [200]);
    expect(rankNews(null, rank)).toBe("opened");
    expect(writeRankMark(rank)).toBe(true);
    expect(rankNews(readRankMark(), rank)).toBeNull();
  });

  it("tells a limit break, a new title and a plain level apart", () => {
    expect(rankNews(creatorRank(200, [198, 2]), creatorRank(201, [198, 3]))).toBe("limitbreak");
    expect(rankNews(creatorRank(2), creatorRank(3))).toBe("title");
    expect(rankNews(creatorRank(3), creatorRank(4))).toBe("levelup");
    expect(rankNews(creatorRank(4), creatorRank(4))).toBeNull();
  });

  it("ignores a broken mark and reports storage that cannot be written", () => {
    window.localStorage.setItem("creative-ai-studio.creator-rank", "{oops");
    expect(readRankMark()).toBeNull();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(writeRankMark(creatorRank(3))).toBe(false);
  });
});
