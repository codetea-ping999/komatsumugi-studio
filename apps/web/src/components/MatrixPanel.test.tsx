import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Batch, BatchItem } from "../lib/batchApi";
import { MatrixPanel } from "./MatrixPanel";

const template = { name: "logo", description: "Logo variants", first_stage_items: 2 };

function makeItem(overrides: Partial<BatchItem> = {}): BatchItem {
  return {
    id: "first",
    index: 0,
    label: "First",
    stage_name: "probe",
    stage_index: 0,
    axis_values: {},
    job_id: "job-first",
    status: "succeeded",
    score: 80,
    output_path: "outputs/first.gif",
    preview_path: null,
    error_message: null,
    promoted: false,
    ...overrides,
  };
}

function makeBatch(items: BatchItem[]): Batch {
  return {
    id: "batch-1",
    name: "GIF comparison",
    media_type: "image",
    project_id: null,
    status: "succeeded",
    stage_index: 0,
    stage_names: ["probe"],
    aggregate: {
      total: items.length,
      pending: 0,
      running: 0,
      succeeded: items.length,
      failed: 0,
      cancelled: 0,
      average_score: 80,
      best_item_id: items[0]?.id ?? null,
    },
    items,
    error_message: null,
    created_at: "2026-07-26T00:00:00+00:00",
    updated_at: "2026-07-26T00:00:00+00:00",
  };
}

function stubBatch(items: BatchItem[]) {
  const batch = makeBatch(items);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = url.includes("/batches/templates")
      ? [template]
      : init?.method === "POST" || url.includes("/batches/batch-1")
        ? batch
        : { items: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
}

class FakeImage {
  static instances: FakeImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 4;
  naturalHeight = 3;
  src = "";
  constructor() {
    FakeImage.instances.push(this);
  }
}

async function showBatch(items: BatchItem[]) {
  stubBatch(items);
  const user = userEvent.setup();
  const view = render(<MatrixPanel modelId="" />);
  await user.type(await screen.findByLabelText("お題"), "logo");
  await user.click(screen.getByRole("button", { name: "2 件を生成" }));
  await screen.findByRole("button", { name: `${items[0].label}を拡大表示` });
  return { user, ...view };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeImage.instances = [];
});

describe("MatrixPanel polling", () => {
  it("keeps updating a running batch after one failed read", async () => {
    const running = { ...makeBatch([makeItem({ status: "running" })]), status: "running" };
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/batches/templates")) {
        return new Response(JSON.stringify([template]), { status: 200 });
      }
      if (url.includes("/batches/batch-1")) {
        reads += 1;
        return reads === 1
          ? new Response(JSON.stringify({ detail: "temporary" }), { status: 503 })
          : new Response(JSON.stringify(makeBatch([makeItem()])), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [running] }), { status: 200 });
    }));

    render(<MatrixPanel modelId="" pollIntervalMs={10} />);

    await waitFor(() => expect(reads).toBe(2));
    // The finished batch needs no further reads, and the error is cleared.
    await waitFor(() => expect(screen.queryByText(/temporary/)).toBeNull());
    await new Promise((resolve) => window.setTimeout(resolve, 60));
    expect(reads).toBe(2);
  });

  it("stops asking for a batch the server says does not exist", async () => {
    const running = { ...makeBatch([makeItem({ status: "running" })]), status: "running" };
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/batches/templates")) {
        return new Response(JSON.stringify([template]), { status: 200 });
      }
      if (url.includes("/batches/batch-1")) {
        reads += 1;
        return new Response(JSON.stringify({ detail: "Batch not found" }), { status: 404 });
      }
      return new Response(JSON.stringify({ items: [running] }), { status: 200 });
    }));

    render(<MatrixPanel modelId="" pollIntervalMs={10} />);

    await waitFor(() => expect(reads).toBe(1));
    await new Promise((resolve) => window.setTimeout(resolve, 60));
    expect(reads).toBe(1);
  });
});

describe("MatrixPanel GIF previews", () => {
  it("keeps GIFs still in both surfaces until the enlarged one is played", async () => {
    const { user, container } = await showBatch([makeItem()]);
    const thumb = screen.getByRole("button", { name: "Firstを拡大表示" });
    expect(within(thumb).getByRole("img", { name: "First" }).tagName).toBe("CANVAS");
    expect(container.querySelector(".matrix-cell__thumb img")).toBeNull();

    await user.click(thumb);
    expect(screen.getByRole("img", { name: "First の拡大プレビュー" }).tagName).toBe("CANVAS");
    expect(container.querySelector(".matrix-inspector__media img")).toBeNull();
    await user.click(screen.getByRole("button", { name: "再生する" }));
    expect(screen.getByRole("img", { name: "First の拡大プレビュー" }).tagName).toBe("IMG");
  });

  it("uses preview_path ahead of output_path when choosing image or GIF", async () => {
    const { user } = await showBatch([
      makeItem({ preview_path: "outputs/still.png", output_path: "outputs/animated.gif" }),
      makeItem({
        id: "second",
        index: 1,
        label: "Second",
        preview_path: "outputs/PREVIEW.GIF?token=abc#frame",
        output_path: "outputs/still.png",
      }),
    ]);
    expect(screen.getByRole("img", { name: "First" }).tagName).toBe("IMG");
    await user.click(screen.getByRole("button", { name: "Firstを拡大表示" }));
    expect(screen.getByRole("img", { name: "First の拡大プレビュー" }).tagName).toBe("IMG");
    expect(screen.getByRole("img", { name: "First" }).getAttribute("src")).toMatch(/still\.png$/);

    await user.click(screen.getByRole("button", { name: "Secondを拡大表示" }));
    expect(screen.getByRole("img", { name: "Second" }).tagName).toBe("CANVAS");
    expect(screen.getByRole("img", { name: "Second の拡大プレビュー" }).tagName).toBe("CANVAS");
  });

  it("clears a failed still-frame load when selecting another GIF", async () => {
    vi.stubGlobal("Image", FakeImage);
    vi.stubGlobal("IntersectionObserver", undefined);
    const { user } = await showBatch([
      makeItem(),
      makeItem({ id: "second", index: 1, label: "Second", output_path: "outputs/second.gif" }),
    ]);
    await user.click(screen.getByRole("button", { name: "Firstを拡大表示" }));
    await waitFor(() => expect(FakeImage.instances.length).toBeGreaterThanOrEqual(3));
    const firstInspectorImage = [...FakeImage.instances]
      .reverse()
      .find((image) => image.src.endsWith("first.gif") && image.onerror);
    expect(firstInspectorImage).toBeTruthy();
    act(() => firstInspectorImage?.onerror?.());
    expect(within(screen.getByRole("region", { name: "First" })).getByRole("alert")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Secondを拡大表示" }));
    expect(within(screen.getByRole("region", { name: "Second" })).queryByRole("alert")).toBeNull();
    expect(screen.getByRole("img", { name: "Second の拡大プレビュー" }).tagName).toBe("CANVAS");
    expect(within(screen.getByRole("button", { name: "Secondを拡大表示" })).getByRole("img", { name: "Second" }).tagName).toBe("CANVAS");
  });
});
