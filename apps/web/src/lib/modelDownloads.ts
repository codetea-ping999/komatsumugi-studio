import { requestJson } from "../studioClient";
import type { MediaType } from "../components/promptFormTypes";

/** What `GET /models` says about a model the Setup screen may download. */
export type ModelDownloadOffer = {
  repoId: string;
  pageUrl: string;
  approxSizeBytes: number;
  licenseName: string;
  licenseUrl: string;
  commercialUse: boolean;
  requiresLogin: boolean;
  /** Sign-in command for this computer; only for models that need one. */
  loginCommand: string | null;
};

export type ModelDownloadOfferPayload = {
  repo_id: string;
  page_url: string;
  approx_size_bytes: number;
  license_name: string;
  license_url: string;
  commercial_use: boolean;
  requires_login: boolean;
  login_command?: string | null;
};

export type DownloadStatus =
  | "preparing"
  | "downloading"
  | "placing"
  | "done"
  | "failed"
  | "cancelled";

export type ModelDownloadJob = {
  id: string;
  modelId: string;
  mediaType: MediaType;
  status: DownloadStatus;
  totalBytes: number;
  downloadedBytes: number;
  message: string;
  errorCode: string | null;
  isAvailable: boolean;
  restartRequired: boolean;
};

type JobPayload = {
  id: string;
  model_id: string;
  media_type: MediaType;
  status: DownloadStatus;
  total_bytes: number;
  downloaded_bytes: number;
  message: string;
  error_code?: string | null;
  is_available?: boolean;
  restart_required?: boolean;
};

type JobListPayload = { active: JobPayload | null; recent: JobPayload[] };

/** The calls the Setup screen makes; tests pass a fake. */
export type ModelDownloadClient = {
  active: () => Promise<ModelDownloadJob | null>;
  get: (jobId: string) => Promise<ModelDownloadJob>;
  start: (
    media: MediaType,
    modelId: string,
    licenseName: string,
    replace?: boolean,
  ) => Promise<ModelDownloadJob>;
  cancel: (jobId: string) => Promise<ModelDownloadJob>;
};

export const activeDownloadStatuses: ReadonlySet<DownloadStatus> = new Set([
  "preparing",
  "downloading",
  "placing",
]);

export function normalizeDownloadOffer(
  payload: ModelDownloadOfferPayload | null | undefined,
): ModelDownloadOffer | null {
  if (!payload) {
    return null;
  }
  return {
    repoId: payload.repo_id,
    pageUrl: payload.page_url,
    approxSizeBytes: payload.approx_size_bytes,
    licenseName: payload.license_name,
    licenseUrl: payload.license_url,
    commercialUse: payload.commercial_use,
    requiresLogin: payload.requires_login,
    loginCommand: payload.login_command ?? null,
  };
}

function normalizeJob(payload: JobPayload): ModelDownloadJob {
  return {
    id: payload.id,
    modelId: payload.model_id,
    mediaType: payload.media_type,
    status: payload.status,
    totalBytes: payload.total_bytes,
    downloadedBytes: payload.downloaded_bytes,
    message: payload.message,
    errorCode: payload.error_code ?? null,
    isAvailable: payload.is_available ?? false,
    restartRequired: payload.restart_required ?? false,
  };
}

export const apiDownloadClient: ModelDownloadClient = {
  async active() {
    const list = await requestJson<JobListPayload>("/models/downloads");
    return list.active ? normalizeJob(list.active) : null;
  },
  async get(jobId) {
    return normalizeJob(
      await requestJson<JobPayload>(`/models/downloads/${encodeURIComponent(jobId)}`),
    );
  },
  async start(media, modelId, licenseName, replace = false) {
    return normalizeJob(
      await requestJson<JobPayload>(`/models/${encodeURIComponent(modelId)}/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ media_type: media, accept_license: licenseName, replace }),
      }),
    );
  },
  async cancel(jobId) {
    return normalizeJob(
      await requestJson<JobPayload>(`/models/downloads/${encodeURIComponent(jobId)}/cancel`, {
        method: "POST",
      }),
    );
  },
};

/** "4.2" for 4.2 GiB: one decimal, which is all a download size needs. */
export function formatGiB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}
