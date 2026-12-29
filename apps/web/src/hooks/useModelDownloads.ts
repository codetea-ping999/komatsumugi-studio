import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaType } from "../components/promptFormTypes";
import {
  activeDownloadStatuses,
  type ModelDownloadClient,
  type ModelDownloadJob,
} from "../lib/modelDownloads";

const POLL_MS = 1000;

/**
 * The download this page last saw running. Every screen that follows downloads
 * shares it, so a download that ends while the user is on another screen is
 * still reported once a download screen is shown again.
 */
const lastRunningJob = new WeakMap<ModelDownloadClient, string>();

export type ModelDownloads = {
  /** The newest job for each model this screen has seen, running or finished. */
  jobsByModel: Record<string, ModelDownloadJob>;
  /** True while any model is downloading: the API runs one at a time. */
  busy: boolean;
  start: (media: MediaType, modelId: string, licenseName: string, replace?: boolean) => Promise<void>;
  cancel: (jobId: string) => Promise<void>;
  /** Forget a finished job so its card returns to its first state. */
  dismiss: (modelId: string) => void;
  startError: Record<string, { message: string; code: string | null }>;
};

/**
 * Follows the API's model downloads. A download keeps running on the API when
 * the user leaves this screen, so on mount the running job is picked up again.
 */
export function useModelDownloads(
  client: ModelDownloadClient | undefined,
  onFinished: (job: ModelDownloadJob) => void,
): ModelDownloads {
  const [jobsByModel, setJobs] = useState<Record<string, ModelDownloadJob>>({});
  const [startError, setStartError] = useState<ModelDownloads["startError"]>({});
  const [polling, setPolling] = useState<string | null>(null);
  const finishedRef = useRef(onFinished);
  useEffect(() => {
    finishedRef.current = onFinished;
  }, [onFinished]);

  const record = useCallback((job: ModelDownloadJob) => {
    const running = activeDownloadStatuses.has(job.status);
    if (client) {
      if (running) {
        lastRunningJob.set(client, job.id);
      } else if (lastRunningJob.get(client) === job.id) {
        lastRunningJob.delete(client);
      }
    }
    setJobs((current) => ({ ...current, [job.modelId]: job }));
    setPolling(running ? job.id : null);
  }, [client]);

  useEffect(() => {
    if (!client) {
      return;
    }
    let cancelled = false;
    client
      .active()
      .then(async (job) => {
        if (cancelled) {
          return;
        }
        if (job) {
          record(job);
          return;
        }
        // Nothing runs now. A download seen earlier may have ended while this
        // screen was closed: report it so the model lists are read again.
        const seen = lastRunningJob.get(client);
        if (!seen) {
          return;
        }
        let finished: ModelDownloadJob;
        try {
          finished = await client.get(seen);
        } catch {
          // The API no longer knows the job (it restarted): nothing to report.
          lastRunningJob.delete(client);
          return;
        }
        if (cancelled) {
          return;
        }
        record(finished);
        if (!activeDownloadStatuses.has(finished.status)) {
          finishedRef.current(finished);
        }
      })
      .catch(() => {
        // An older API without download routes: the cards still offer placing by hand.
      });
    return () => {
      cancelled = true;
    };
  }, [client, record]);

  useEffect(() => {
    if (!client || !polling) {
      return;
    }
    let stopped = false;
    const timer = window.setInterval(() => {
      client
        .get(polling)
        .then((job) => {
          if (stopped) {
            return;
          }
          record(job);
          if (!activeDownloadStatuses.has(job.status)) {
            finishedRef.current(job);
          }
        })
        .catch(() => {
          // A missed poll is retried on the next tick.
        });
    }, POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [client, polling, record]);

  const start = useCallback<ModelDownloads["start"]>(
    async (media, modelId, licenseName, replace) => {
      if (!client) {
        return;
      }
      setStartError(({ [modelId]: _dropped, ...rest }) => rest);
      try {
        record(await client.start(media, modelId, licenseName, replace));
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error
            ? ((error as { code: string | null }).code ?? null)
            : null;
        const message = error instanceof Error ? error.message : String(error);
        setStartError((current) => ({ ...current, [modelId]: { message, code } }));
      }
    },
    [client, record],
  );

  const cancel = useCallback<ModelDownloads["cancel"]>(
    async (jobId) => {
      if (!client) {
        return;
      }
      try {
        record(await client.cancel(jobId));
      } catch {
        // The next poll shows whatever state the job reached.
      }
    },
    [client, record],
  );

  const dismiss = useCallback((modelId: string) => {
    setJobs(({ [modelId]: _dropped, ...rest }) => rest);
    setStartError(({ [modelId]: _dropped, ...rest }) => rest);
  }, []);

  const busy = Object.values(jobsByModel).some((job) => activeDownloadStatuses.has(job.status));
  return { jobsByModel, busy, start, cancel, dismiss, startError };
}
