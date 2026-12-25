import type { ModelInstallCardDownload } from "../components/ModelInstallCard";
import type { MediaType, ModelOption } from "../components/promptFormTypes";
import type { ModelDownloads } from "../hooks/useModelDownloads";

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
