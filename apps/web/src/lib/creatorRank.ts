/**
 * Creator rank: a playful level and title earned by finished generations.
 * Titles are original light-novel-style epithets (no existing work's names).
 * Keys are the Japanese source text; English lives in i18n/en.ts.
 *
 * Everything is derived from the finished counts, so there is nothing to save
 * or migrate and a level can only go up. Works made while the level waits at a
 * cap still count: breaking the cap releases the banked levels at once.
 */
export const MAX_LEVEL = 999;

/** Finished works that reach Lv 90 and Lv 999. */
const LAST_CAP_LEVEL = 90;
const LAST_CAP_WORKS = 1000;
const MAX_LEVEL_WORKS = 10000;

/** Each break needs `works` finished generations in `kinds` different media. */
export const limitBreaks: ReadonlyArray<{ cap: number; kinds: number; works: number }> = [
  { cap: 30, kinds: 2, works: 3 },
  { cap: 60, kinds: 3, works: 10 },
  { cap: LAST_CAP_LEVEL, kinds: 4, works: 10 },
];

/**
 * Finished works needed for a level, ignoring caps. One work per level at the
 * start, about 21 per level near Lv 90, then a steady 10 or so up to Lv 999.
 */
export function worksForLevel(level: number): number {
  const step = Math.min(MAX_LEVEL, Math.max(1, Math.floor(level))) - 1;
  const lastStep = LAST_CAP_LEVEL - 1;
  if (step <= lastStep) {
    const curve = (LAST_CAP_WORKS - lastStep) / (lastStep * (lastStep - 1));
    return step + Math.round(curve * step * (step - 1));
  }
  return (
    LAST_CAP_WORKS +
    Math.round(
      ((step - lastStep) * (MAX_LEVEL_WORKS - LAST_CAP_WORKS)) / (MAX_LEVEL - LAST_CAP_LEVEL),
    )
  );
}

/**
 * The first seven titles keep the work counts they had when Lv 7 was the top,
 * so nobody loses one. Later titles come with a level.
 */
export const creatorTitles: ReadonlyArray<{ works?: number; level?: number; title: string }> = [
  { works: 0, title: "見習いクリエイター" },
  { works: 3, title: "駆け出しの演出家" },
  { works: 10, title: "術式を編む者" },
  { works: 25, title: "夕焼けの絵師" },
  { works: 50, title: "工房の主" },
  { works: 100, title: "物語を統べる者" },
  { works: 200, title: "伝説の創造主" },
  { level: 60, title: "千の扉を開く者" },
  { level: 90, title: "限界に挑む者" },
  { level: 100, title: "限界を超えし者" },
  { level: 200, title: "星図を描く者" },
  { level: 300, title: "時を彩る者" },
  { level: 500, title: "幾千の世界の語り部" },
  { level: 700, title: "天地を織る者" },
  { level: 999, title: "無限の創造主" },
];

export type LimitTrial = {
  /** Different media needed, and finished works needed in each. */
  kinds: number;
  works: number;
  /** Media that already meet `works`, capped at `kinds`. */
  done: number;
};

export type CreatorRank = {
  level: number;
  /** Highest level reachable until the next limit break. */
  cap: number;
  /** Limits broken so far. */
  breaks: number;
  title: string;
  /** Next title and what earns it, or null at the last one. */
  nextTitle: { works?: number; level?: number; remaining: number } | null;
  /** Works still needed for the next level (0 at a cap or the top). */
  remaining: number;
  /** 0..1 progress to the next level, or through the trial at a cap. */
  progress: number;
  /** Set only while the level waits at a cap. */
  trial: LimitTrial | null;
  /** Level reached as soon as the current cap is broken. */
  bankedLevel: number;
};

function wholeCount(value: number): number {
  return Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
}

function levelForWorks(count: number): number {
  let level = 1;
  while (level < MAX_LEVEL && count >= worksForLevel(level + 1)) {
    level += 1;
  }
  return level;
}

export function creatorRank(finished: number, finishedByKind: readonly number[] = []): CreatorRank {
  const count = wholeCount(finished);
  const kindsWith = (works: number) =>
    finishedByKind.filter((value) => wholeCount(value) >= works).length;

  const earned = levelForWorks(count);
  // A break counts once its cap is reached, so the moment is never spent early.
  let breaks = 0;
  while (
    breaks < limitBreaks.length &&
    earned >= limitBreaks[breaks].cap &&
    kindsWith(limitBreaks[breaks].works) >= limitBreaks[breaks].kinds
  ) {
    breaks += 1;
  }
  const gate = limitBreaks[breaks];
  const cap = gate?.cap ?? MAX_LEVEL;
  const level = Math.min(earned, cap);
  const trial =
    gate && level === cap
      ? {
          kinds: gate.kinds,
          works: gate.works,
          done: Math.min(gate.kinds, kindsWith(gate.works)),
        }
      : null;

  const hasTitle = (entry: (typeof creatorTitles)[number]) =>
    entry.level === undefined ? count >= (entry.works ?? 0) : level >= entry.level;
  const upcoming = creatorTitles.findIndex((entry) => !hasTitle(entry));
  const titleIndex = (upcoming === -1 ? creatorTitles.length : upcoming) - 1;
  const next = creatorTitles[titleIndex + 1];

  const from = worksForLevel(level);
  const to = worksForLevel(level + 1);
  const top = level === MAX_LEVEL;

  return {
    level,
    cap,
    breaks,
    title: creatorTitles[titleIndex].title,
    nextTitle: next
      ? {
          works: next.works,
          level: next.level,
          remaining: next.works === undefined ? 0 : next.works - count,
        }
      : null,
    remaining: top || trial ? 0 : to - count,
    progress: top ? 1 : trial ? trial.done / trial.kinds : (count - from) / (to - from),
    trial,
    bankedLevel: Math.min(earned, limitBreaks[breaks + 1]?.cap ?? MAX_LEVEL),
  };
}

/** The rank this browser last showed. Only decides what to celebrate. */
export type RankMark = { level: number; breaks: number; title: string };

const RANK_STORAGE_KEY = "creative-ai-studio.creator-rank";
/** The top level before limits could be broken. */
const OLD_MAX_LEVEL = 7;

export function readRankMark(): RankMark | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(RANK_STORAGE_KEY) ?? "null") as
      | Partial<RankMark>
      | null;
    if (
      typeof value?.level === "number" &&
      typeof value.breaks === "number" &&
      typeof value.title === "string"
    ) {
      return { level: value.level, breaks: value.breaks, title: value.title };
    }
  } catch {
    // Unreadable storage counts as not shown yet.
  }
  return null;
}

/** Returns false when the mark could not be kept, so one-time news is skipped. */
export function writeRankMark({ level, breaks, title }: RankMark): boolean {
  try {
    window.localStorage.setItem(RANK_STORAGE_KEY, JSON.stringify({ level, breaks, title }));
    return true;
  } catch {
    return false;
  }
}

export type RankNews = "opened" | "limitbreak" | "title" | "levelup";

/**
 * What to celebrate since the last rank shown. "opened" appears once in a
 * browser with no mark whose level is already past the old top of 7.
 */
export function rankNews(previous: RankMark | null, rank: CreatorRank): RankNews | null {
  if (!previous) {
    return rank.level > OLD_MAX_LEVEL ? "opened" : null;
  }
  if (rank.breaks > previous.breaks) {
    return "limitbreak";
  }
  // A title can also arrive between two levels, or while waiting at a cap.
  if (rank.level >= previous.level && rank.title !== previous.title) {
    return "title";
  }
  return rank.level > previous.level ? "levelup" : null;
}
