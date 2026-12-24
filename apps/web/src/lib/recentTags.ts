const RECENT_TAGS_STORAGE_KEY = "creative-ai-studio.recent-tags.v1";
const RECENT_TAG_LIMIT = 12;

export function readRecentTags(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_TAGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string" && tag.length > 0)
      : [];
  } catch {
    return [];
  }
}

export function rememberRecentTags(tags: string[]): void {
  if (!tags.length) return;
  const next = [...new Set([...tags, ...readRecentTags()])].slice(0, RECENT_TAG_LIMIT);
  try {
    window.localStorage.setItem(RECENT_TAGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage can be unavailable; recent suggestions are best-effort.
  }
}
