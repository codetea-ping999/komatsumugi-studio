import type { MediaType, PromptFormSubmitValues } from "../components/promptFormTypes";

/**
 * Remembers the composer across a reload or an app restart: what was typed for
 * each media type, and which job was still running. Everything stays in this
 * browser's storage.
 */
const DRAFTS_KEY = "creative-ai-studio.composer-drafts.v1";
const ACTIVE_JOB_KEY = "creative-ai-studio.active-job";
const PROJECT_KEY = "creative-ai-studio.project";

type Drafts = Record<MediaType, Partial<PromptFormSubmitValues>>;
type Defaults = Record<MediaType, PromptFormSubmitValues>;

const nullableNumberKeys = new Set(["seed", "extendStrideSeconds"]);

function matchesDefault(key: string, value: unknown, fallback: unknown): boolean {
  if (nullableNumberKeys.has(key)) {
    return value === null || (typeof value === "number" && Number.isFinite(value));
  }
  return typeof value === typeof fallback && (typeof value !== "number" || Number.isFinite(value));
}

export function readStoredDrafts(defaults: Defaults): Drafts {
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(DRAFTS_KEY) ?? "{}");
    if (parsed && typeof parsed === "object") {
      stored = parsed as Record<string, unknown>;
    }
  } catch {
    // Unreadable or blocked storage just means starting from an empty form.
  }

  return Object.fromEntries(
    Object.entries(defaults).map(([media, values]) => {
      const saved = stored[media];
      if (!saved || typeof saved !== "object") {
        return [media, values];
      }
      const usable = Object.entries(saved).filter(
        ([key, value]) =>
          key !== "mediaType" &&
          key in values &&
          matchesDefault(key, value, values[key as keyof PromptFormSubmitValues]),
      );
      return [media, { ...values, ...Object.fromEntries(usable) }];
    }),
  ) as Drafts;
}

export function storeDrafts(drafts: Drafts, defaults: Defaults): void {
  // Only what differs from the defaults, so a later release can still change
  // a default for people who never touched that field.
  const changed = Object.fromEntries(
    Object.entries(drafts).map(([media, draft]) => [
      media,
      Object.fromEntries(
        Object.entries(draft).filter(
          ([key, value]) =>
            value !== defaults[media as MediaType][key as keyof PromptFormSubmitValues],
        ),
      ),
    ]),
  );
  try {
    window.localStorage.setItem(DRAFTS_KEY, JSON.stringify(changed));
  } catch {
    // Storage can be full or refused; the draft still lives in this page.
  }
}

export function readStoredProjectId(): string {
  try {
    return window.localStorage.getItem(PROJECT_KEY) ?? "";
  } catch {
    return "";
  }
}

export function storeProjectId(projectId: string): void {
  try {
    if (projectId) {
      window.localStorage.setItem(PROJECT_KEY, projectId);
    } else {
      window.localStorage.removeItem(PROJECT_KEY);
    }
  } catch {
    // Without storage the choice lasts until the next reload.
  }
}

export function readActiveJobId(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_JOB_KEY);
  } catch {
    return null;
  }
}

export function storeActiveJobId(jobId: string | null): void {
  try {
    if (jobId) {
      window.localStorage.setItem(ACTIVE_JOB_KEY, jobId);
    } else {
      window.localStorage.removeItem(ACTIVE_JOB_KEY);
    }
  } catch {
    // Without storage the job is simply not picked up again after a reload.
  }
}
