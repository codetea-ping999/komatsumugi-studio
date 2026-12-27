import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { helperKey, storeHelperKey } from "../lib/promptOrganizer";
import { VariationSuggestion } from "./VariationSuggestion";

function stubPlans(...replies: Array<Record<string, unknown> | Error>) {
  const bodies: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      const reply = replies.shift();
      if (!reply || reply instanceof Error) throw reply ?? new Error("unexpected request");
      return new Response(JSON.stringify(reply), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return bodies;
}

const morning = { look: "morning", prompt: "soft morning light, a cat", lora_scale: null, used_helper: false };
const windowLight = { look: "window", prompt: "soft window light, a cat", lora_scale: 0.88, used_helper: true };

describe("VariationSuggestion", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("asks for a different idea each time and creates only the accepted one", async () => {
    storeHelperKey(helperKey({ serverId: "ollama", serverName: "Ollama", model: "a|b" }));
    const bodies = stubPlans(morning, windowLight);
    const onCreate = vi.fn();
    const user = userEvent.setup();
    render(<VariationSuggestion assetId="a1" disabled={false} onCreate={onCreate} />);
    expect(bodies).toEqual([]);

    await user.click(screen.getByText("構図と光を変えた案"));
    expect(await screen.findByText("soft morning light, a cat")).toBeTruthy();
    expect(screen.getByText(/言語モデルから答えを得られなかった/)).toBeTruthy();
    expect(screen.queryByText(/LoRA/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "別の提案" }));
    expect(await screen.findByText("soft window light, a cat")).toBeTruthy();
    expect(screen.getByText(/このパソコンの言語モデルが選びました。 LoRA の強さ 0.88/)).toBeTruthy();
    const helper = { server_id: "ollama", model: "a|b" };
    expect(bodies).toEqual([{ avoid: null, helper }, { avoid: "morning", helper }]);

    expect(onCreate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "この設定で1枚作る" }));
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(windowLight);
  });

  it("reports a failure and can be tried again", async () => {
    const bodies = stubPlans(new Error("boom"), morning);
    const user = userEvent.setup();
    render(<VariationSuggestion assetId="a1" disabled={false} onCreate={vi.fn()} />);

    await user.click(screen.getByText("構図と光を変えた案"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    const create = screen.getByRole("button", { name: "この設定で1枚作る" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "提案を見る" }));
    await waitFor(() => expect(create.disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(bodies[0]).toEqual({ avoid: null, helper: null });
  });
});
