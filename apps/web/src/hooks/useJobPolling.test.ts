import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useJobPolling } from "./useJobPolling";

const completed = {
  id: "job_synthetic",
  status: "succeeded",
};

function setup() {
  vi.useFakeTimers();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("EventSource", undefined);
  const onJobUpdate = vi.fn();
  const onJobError = vi.fn();
  const hook = renderHook(() => useJobPolling({ onJobUpdate, onJobError }));
  act(() => hook.result.current.setActiveJobId(completed.id));
  return { ...hook, fetch, onJobUpdate, onJobError };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useJobPolling connectivity", () => {
  it.each([200, 404])("ignores a deferred previous job after another job owns the UI (HTTP %s)", async (status) => {
    let resolveOld!: (response: Response) => void;
    const deferred = new Promise<Response>((resolve) => { resolveOld = resolve; });
    const fetch = vi.fn().mockReturnValueOnce(deferred)
      .mockResolvedValueOnce(Response.json({ id: "new", status: "queued" }));
    vi.stubGlobal("fetch", fetch);
    const onJobUpdate = vi.fn();
    const onJobError = vi.fn();
    let epoch = 0;
    const { result } = renderHook(() => useJobPolling({
      onJobUpdate, onJobError,
      captureJobUpdateGuard: () => {
        const initial = epoch;
        return () => epoch === initial;
      },
    }));
    const old = result.current.loadJob("old");
    epoch += 1;
    await act(async () => {
      result.current.setActiveJobId("new");
      await result.current.loadJob("new");
    });
    await act(async () => {
      resolveOld(Response.json({ id: "old", status: "failed" }, { status }));
      await old;
    });
    expect(result.current.latestJob).toMatchObject({ id: "new", status: "queued" });
    expect(result.current.activeJobId).toBe("new");
    expect(onJobUpdate).toHaveBeenCalledTimes(1);
    expect(onJobError).not.toHaveBeenCalled();
  });

  it("retains the same job after a transient fetch failure and observes completion", async () => {
    const { result, fetch, onJobUpdate, onJobError } = setup();
    fetch.mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce(Response.json(completed));

    await advance(2000);
    expect(onJobError).toHaveBeenCalledWith(expect.any(TypeError), true, completed.id);
    expect(result.current.activeJobId).toBe(completed.id);

    await advance(2000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.latestJob?.status).toBe("succeeded");
    expect(result.current.activeJobId).toBeNull();
    expect(onJobUpdate).toHaveBeenCalledWith(completed, true);
  });

  it("bounds outage retry traffic, then wakes tracking of the same ID when online", async () => {
    const { result, fetch } = setup();
    fetch.mockImplementation(() => Promise.resolve(Response.json({}, { status: 503 })));

    await advance(30_000);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(result.current.activeJobId).toBe(completed.id);

    fetch.mockResolvedValueOnce(Response.json(completed));
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(result.current.latestJob?.status).toBe("succeeded");
    expect(result.current.activeJobId).toBeNull();
  });

  it("does not retry a definitive missing job", async () => {
    const { result, fetch, onJobError } = setup();
    fetch.mockResolvedValueOnce(Response.json({ detail: "Job not found" }, { status: 404 }));

    await advance(2000);
    expect(onJobError).toHaveBeenCalledWith(expect.objectContaining({ status: 404 }), false, completed.id);
    expect(result.current.activeJobId).toBeNull();
    await advance(8000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
