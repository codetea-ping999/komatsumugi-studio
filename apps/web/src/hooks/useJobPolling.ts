import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import { terminalStatuses, type JobResponse } from "../studio";
import { requestJson, StudioHttpError } from "../studioClient";

export interface UseJobPollingOptions {
  /**
   * Called after every fetched job update, terminal or not, with the same
   * refreshAfterFinish flag the caller passed to loadJob. Gallery/project
   * refresh and any UI messaging live here, not in this hook, so a caller
   * can keep its existing refreshStudio() -> loadProjects() sequencing.
   */
  onJobUpdate: (job: JobResponse, refreshAfterFinish: boolean) => void | Promise<void>;
  /** Captures ownership of the UI before the fetch; check again after it resolves. */
  captureJobUpdateGuard?: (jobId: string) => () => boolean;
  onJobError: (error: unknown, retryable: boolean, jobId: string) => void;
}

/**
 * Owns the currently-tracked job and polls it every 2s while active.
 *
 * The dependency array below intentionally omits `loadJob`: onJobUpdate/
 * onJobError are recreated every render on the caller's side, so including
 * it would tear down and restart the interval on every unrelated re-render
 * instead of only when the tracked job changes. This mirrors the polling
 * effect's original dependency array before this hook existed.
 */
export function useJobPolling({ onJobUpdate, onJobError, captureJobUpdateGuard }: UseJobPollingOptions) {
  const [latestJob, setLatestJob] = useState<JobResponse | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  const failureBudget = useRef({ jobId: "", count: 0 });
  const inFlight = useRef(new Set<string>());

  const loadJob = useCallback(
    async (jobId: string, refreshAfterFinish = false): Promise<void> => {
      if (inFlight.current.has(jobId)) {
        return;
      }
      const canUpdate = captureJobUpdateGuard?.(jobId);
      if (canUpdate && !canUpdate()) return;
      inFlight.current.add(jobId);
      try {
        let payload: JobResponse;
        try {
          payload = await requestJson<JobResponse>(`/jobs/${jobId}`, {
            signal: AbortSignal.timeout(8000),
          });
        } catch (error) {
          if (canUpdate && !canUpdate()) return;
          const retryable = !(error instanceof StudioHttpError)
            || error.status === 408 || error.status === 429 || error.status >= 500;
          if (retryable) {
            const sameJob = failureBudget.current.jobId === jobId;
            failureBudget.current = {
              jobId,
              count: (sameJob ? failureBudget.current.count : 0) + 1,
            };
          } else {
            setActiveJobId(id => id === jobId ? null : id);
          }
          onJobError(error, retryable, jobId);
          return;
        }
        if (canUpdate && !canUpdate()) return;
        failureBudget.current = { jobId, count: 0 };
        startTransition(() => {
          setLatestJob(payload);
        });

        if (terminalStatuses.has(payload.status)) {
          setActiveJobId(id => id === jobId ? null : id);
        }
        await onJobUpdate(payload, refreshAfterFinish);
      } finally {
        inFlight.current.delete(jobId);
      }
    },
    [onJobUpdate, onJobError, captureJobUpdateGuard],
  );

  const loadJobRef = useRef(loadJob);
  useEffect(() => {
    loadJobRef.current = loadJob;
  }, [loadJob]);

  useEffect(() => {
    if (!activeJobId) {
      return undefined;
    }

    const resume = () => {
      failureBudget.current = { jobId: activeJobId, count: 0 };
      void loadJobRef.current(activeJobId, true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") resume();
    };
    const timer = window.setInterval(() => {
      const consecutiveFailures = failureBudget.current.jobId === activeJobId
        ? failureBudget.current.count : 0;
      // Bound retry traffic during a longer outage. Keep the ID so a wake,
      // focus, or online signal can resume the same job.
      if (consecutiveFailures < 4) void loadJobRef.current(activeJobId, true);
    }, 2000);
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeJobId]);

  return { latestJob, setLatestJob, activeJobId, setActiveJobId, loadJob };
}
