import { useModelDownloads } from "../hooks/useModelDownloads";
import { cardDownload, recommendedModelId, suggestedFirst } from "../lib/modelCards";
import type { ModelDownloadClient } from "../lib/modelDownloads";
import { getInstallGuide } from "../lib/modelInstallGuide";
import { ModelInstallCard } from "./ModelInstallCard";
import type {
  LocalModelInstallOptions,
  LocalModelInstallOutcome,
  LocalModelInstallPhase,
  MediaType,
  ModelOption,
} from "./promptFormTypes";

type ModelInstallListProps = {
  mediaType: MediaType;
  models: ModelOption[];
  onInstallLocalModel: (
    media: MediaType,
    modelId: string,
    options?: LocalModelInstallOptions,
    onPhase?: (phase: LocalModelInstallPhase) => void,
  ) => Promise<LocalModelInstallOutcome>;
  downloadClient: ModelDownloadClient;
  onModelsChanged: (media: MediaType) => void;
};

/** Missing models of one media type, each with its download, for the create screen. */
export function ModelInstallList({
  mediaType,
  models,
  onInstallLocalModel,
  downloadClient,
  onModelsChanged,
}: ModelInstallListProps) {
  const downloads = useModelDownloads(downloadClient, (job) => {
    if (job.status === "done") {
      onModelsChanged(job.mediaType);
    }
  });
  const recommendedId = recommendedModelId(models);
  return (
    <ul className="setup-missing">
      {suggestedFirst(models, recommendedId).map((model) => (
        <ModelInstallCard
          key={model.id}
          model={model}
          recommended={model.id === recommendedId}
          guide={getInstallGuide(mediaType, model)}
          onInstallLocalModel={(modelId, options, onPhase) =>
            onInstallLocalModel(mediaType, modelId, options, onPhase)
          }
          download={cardDownload(downloads, mediaType, model.id)}
        />
      ))}
    </ul>
  );
}
