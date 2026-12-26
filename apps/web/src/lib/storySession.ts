/**
 * Remembers which writing stage is still running, so that leaving the story
 * screen or reloading does not lose its result. Kept in this browser only.
 */
const PENDING_STAGE_KEY = "creative-ai-studio.pending-story-stage";

export type PendingStoryStage = { storyId: string; task: string; jobId: string };

export function readPendingStage(): PendingStoryStage | null {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(PENDING_STAGE_KEY) ?? "null");
    if (!value || typeof value !== "object") return null;
    const { storyId, task, jobId } = value as Record<string, unknown>;
    return typeof storyId === "string" && typeof task === "string" && typeof jobId === "string"
      ? { storyId, task, jobId }
      : null;
  } catch {
    return null;
  }
}

export function storePendingStage(stage: PendingStoryStage | null): void {
  try {
    if (stage) {
      window.localStorage.setItem(PENDING_STAGE_KEY, JSON.stringify(stage));
    } else {
      window.localStorage.removeItem(PENDING_STAGE_KEY);
    }
  } catch {
    // Without storage the stage is simply not picked up again after a reload.
  }
}
