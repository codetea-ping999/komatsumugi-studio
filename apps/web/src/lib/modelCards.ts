import type { ModelInstallCardDownload } from "../components/ModelInstallCard";
import type { MediaType, ModelOption } from "../components/promptFormTypes";
import type { ModelDownloads } from "../hooks/useModelDownloads";
import { isPlaceholderModel } from "./placeholderModels";

/** One model's view of the shared download state. */
export function cardDownload(
  downloads: ModelDownloads,
  media: MediaType,
  modelId: string,
): ModelInstallCardDownload {
  const job = downloads.jobsByModel[modelId] ?? null;
  const ownActive =
    job !== null && (job.status === "preparing" || job.status === "downloading" || job.status === "placing");
  return {
    job,
    startError: downloads.startError[modelId] ?? null,
    otherBusy: downloads.busy && !ownActive,
    start: (licenseName, replace) => {
      void downloads.start(media, modelId, licenseName, replace);
    },
    cancel: (jobId) => {
      void downloads.cancel(jobId);
    },
    dismiss: () => downloads.dismiss(modelId),
  };
}

/** Downloadable models first, no sign-in before sign-in, then by size. */
export function easiestFirst(models: ModelOption[]): ModelOption[] {
  const rank = (model: ModelOption) =>
    model.download ? (model.download.requiresLogin ? 1 : 0) : 2;
  return [...models].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.download?.approxSizeBytes ?? 0) - (b.download?.approxSizeBytes ?? 0),
  );
}

/**
 * The model to suggest to someone who has none yet: the default one when it can
 * be downloaded without signing in, otherwise the easiest. Null when an AI model
 * for the same task already works (speech does not count as music) or there is
 * nothing to choose between.
 */
export function recommendedModelId(models: ModelOption[]): string | null {
  const coveredTasks = new Set(
    models
      .filter((model) => model.isAvailable && !isPlaceholderModel(model))
      .map((model) => model.taskType),
  );
  const missing = models.filter(
    (model) => !model.isAvailable && !coveredTasks.has(model.taskType),
  );
  const candidates = easiestFirst(missing).filter(
    (model) => model.download && !model.download.requiresLogin,
  );
  if (missing.length < 2 || candidates.length === 0) {
    return null;
  }
  return (candidates.find((model) => model.isDefault) ?? candidates[0]).id;
}

/** The suggested model on top, the rest easiest first. */
export function suggestedFirst(models: ModelOption[], recommendedId: string | null): ModelOption[] {
  return easiestFirst(models).sort(
    (a, b) => Number(b.id === recommendedId) - Number(a.id === recommendedId),
  );
}

/** A fixed identity preview is opt-in even when it is the only ready model. */
export function preferredAutomaticModel(models: readonly ModelOption[]): ModelOption | undefined {
  const eligible = models.filter((model) => model.isAvailable &&
    model.id !== "gnm-body-preview" && model.id !== "gnm-body-preview-local");
  return eligible.find((model) => model.isDefault) ?? eligible[0];
}
