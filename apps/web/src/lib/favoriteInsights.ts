import { requestJson } from "../studioClient";
import type { MediaType } from "../components/promptFormTypes";

export type FavoriteCount = { name: string; favorites: number; works: number };

export type FavoriteInsights = {
  favorite_total: number;
  work_total: number;
  models: FavoriteCount[];
  words: FavoriteCount[];
  prompts: { asset_id: string; prompt: string }[];
};

/** Words borrowed from other favorites for each suggested prompt. */
const EXTRA_WORDS = 2;

export function fetchFavoriteInsights(mediaType: MediaType): Promise<FavoriteInsights> {
  return requestJson<FavoriteInsights>(`/gallery/favorites/insights?media_type=${mediaType}`);
}

export function hasWord(prompt: string, word: string): boolean {
  return prompt.toLowerCase().includes(word.toLowerCase());
}

const isJapanese = (text: string) => /[ぁ-んァ-ヶ一-龯]/.test(text);

export function addWord(prompt: string, word: string): string {
  if (hasWord(prompt, word)) return prompt;
  const base = prompt.trim().replace(/[,、]+$/, "");
  return base ? `${base}${isJapanese(base) ? "、" : ", "}${word}` : word;
}

/**
 * One favorite's prompt plus words that recur in the other favorites.
 * `turn` walks through the favorites, so the same list always gives the same ideas.
 */
export function suggestPrompt(insights: FavoriteInsights, turn: number): string | null {
  const { prompts, words } = insights;
  if (prompts.length === 0) return null;
  const base = prompts[turn % prompts.length].prompt.trim();
  // Keep one language per prompt: mixing them weakens what image models read.
  const fresh = words.filter(
    (word) => !hasWord(base, word.name) && isJapanese(word.name) === isJapanese(base),
  );
  const start = Math.floor(turn / prompts.length) * EXTRA_WORDS;
  const extras = Array.from(
    { length: Math.min(EXTRA_WORDS, fresh.length) },
    (_, index) => fresh[(start + index) % fresh.length].name,
  );
  return extras.reduce(addWord, base);
}
