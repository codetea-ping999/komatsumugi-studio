import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useModelDownloads } from "./useModelDownloads";
import type { ModelDownloadClient, ModelDownloadJob } from "../lib/modelDownloads";

function job(status: ModelDownloadJob["status"]): ModelDownloadJob {
  return {
    id: "job-1",
    modelId: "ssd-1b",
    mediaType: "image",
    status,
  } as ModelDownloadJob;
}

function Probe({ client, onFinished }: { client: ModelDownloadClient; onFinished: (job: ModelDownloadJob) => void }) {
  useModelDownloads(client, onFinished);
  return null;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useModelDownloads", () => {
  it("reports a download that finished while no download screen was open", async () => {
    const client = {
      active: vi.fn().mockResolvedValueOnce(job("downloading")).mockResolvedValue(null),
      get: vi.fn().mockResolvedValue(job("done")),
      start: vi.fn(),
      cancel: vi.fn(),
    } as unknown as ModelDownloadClient;

    const first = render(<Probe client={client} onFinished={vi.fn()} />);
    await flush();
    first.unmount();

    const onFinished = vi.fn();
    render(<Probe client={client} onFinished={onFinished} />);
    await flush();

    expect(client.get).toHaveBeenCalledWith("job-1");
    expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({ status: "done" }));
  });

  it("does not report anything when no download was seen", async () => {
    const client = {
      active: vi.fn().mockResolvedValue(null),
      get: vi.fn(),
      start: vi.fn(),
      cancel: vi.fn(),
    } as unknown as ModelDownloadClient;
    const onFinished = vi.fn();
    render(<Probe client={client} onFinished={onFinished} />);
    await flush();
    expect(client.get).not.toHaveBeenCalled();
    expect(onFinished).not.toHaveBeenCalled();
  });
});
