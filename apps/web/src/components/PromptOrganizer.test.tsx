import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "../i18n/en";
import { framingAxes } from "../lib/promptOrganizer";
import { PromptForm } from "./PromptForm";

const server = { id: "ollama", name: "Ollama", models: ["qwen3:8b", "gemma3"] };
const organized = {
  prompt: "full body shot, a small robot",
  negative_prompt: "text",
  summary_ja: "小さなロボットの全身です。",
  warnings: [] as string[],
};

let servers: unknown[];
let answer: { status: number; body: unknown };
let sent: Array<Record<string, unknown>>;

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  window.localStorage.clear();
  servers = [server];
  answer = { status: 200, body: organized };
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/prompts/helpers")) return respond(200, { servers });
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return respond(answer.status, answer.body);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const promptField = () => screen.getByLabelText("プロンプト") as HTMLTextAreaElement;
const organize = () => screen.getByRole("button", { name: "整理する" }) as HTMLButtonElement;

describe("PromptOrganizer", () => {
  it("proposes first, applies on request, and restores the original", async () => {
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" />);
    await user.clear(promptField());
    expect(organize().disabled).toBe(true);

    await user.type(promptField(), "ロボット");
    await user.selectOptions(screen.getByLabelText("写す範囲"), "full");
    await user.click(organize());

    expect(await screen.findByText("小さなロボットの全身です。")).toBeTruthy();
    expect(promptField().value).toBe("ロボット");
    expect(sent[0]).toMatchObject({
      prompt: "ロボット",
      framing: { shot: "full" },
      helper: { server_id: "ollama", model: "qwen3:8b" },
    });

    await user.click(screen.getByRole("button", { name: "この内容を使う" }));
    expect(promptField().value).toBe(organized.prompt);

    await user.click(screen.getByRole("button", { name: "元の文に戻す" }));
    expect(promptField().value).toBe("ロボット");
  });

  it.each(["プロンプト", "避けたい要素"])("does not offer to restore once %s was edited", async (field) => {
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" initialValues={{ prompt: "ロボット" }} />);
    await user.click(organize());
    await user.click(await screen.findByRole("button", { name: "この内容を使う" }));
    expect(screen.getByRole("button", { name: "元の文に戻す" })).toBeTruthy();
    await user.type(screen.getByLabelText(field), "!");
    expect(screen.queryByRole("button", { name: "元の文に戻す" })).toBeNull();
  });

  it("organizes the simple brief while the prompt is empty", async () => {
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" initialValues={{ prompt: "" }} />);
    await user.click(screen.getByRole("tab", { name: "選んで作る" }));
    await user.type(screen.getByLabelText("1. 主役・内容"), "ロボット");
    await user.click(organize());
    await screen.findByText(organized.prompt);
    expect(sent[0].prompt).toMatch(/^ロボット, /);
  });

  it("works without a language model and says what is missing", async () => {
    servers = [];
    answer.body = { ...organized, summary_ja: "", warnings: ["japanese_left"] };
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" initialValues={{ prompt: "ロボット" }} />);
    await user.click(organize());
    expect(await screen.findByText(/日本語は英語に直していません/)).toBeTruthy();
    expect(screen.getByText(/Strata、Ollama、LM Studio/)).toBeTruthy();
    expect(sent[0].helper).toBeNull();

    // A server started afterwards is found on the next press.
    servers = [server];
    await user.click(organize());
    expect(await screen.findByLabelText("整理に使う言語モデル")).toBeTruthy();
    expect(sent[1].helper).toMatchObject({ server_id: "ollama" });
  });

  it("remembers the chosen model and can skip it", async () => {
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" initialValues={{ prompt: "ロボット" }} />);
    await user.click(organize());
    const select = await screen.findByLabelText("整理に使う言語モデル");
    await user.selectOptions(select, "none");
    await user.click(organize());
    await screen.findByText(organized.prompt);
    expect(sent[1].helper).toBeNull();
    await user.selectOptions(select, "ollama|gemma3");
    cleanup();

    render(<PromptForm mediaType="image" initialValues={{ prompt: "ロボット" }} />);
    await user.click(organize());
    await screen.findByText(organized.prompt);
    expect(sent[2].helper).toMatchObject({ model: "gemma3" });
  });

  it("lists the models of every server that is running", async () => {
    servers = [
      { id: "port-8080", name: "Strata / llama.cpp", models: ["/models/qwen3-8b-q4.gguf"] },
      server,
    ];
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" initialValues={{ prompt: "ロボット" }} />);
    await user.click(organize());
    const select = await screen.findByLabelText<HTMLSelectElement>("整理に使う言語モデル");
    expect([...select.options].map((option) => option.text)).toEqual([
      "qwen3-8b-q4.gguf（Strata / llama.cpp）",
      "qwen3:8b（Ollama）",
      "gemma3（Ollama）",
      "使わない（構図の言葉だけ足す）",
    ]);
    expect(sent[0].helper).toMatchObject({ model: "/models/qwen3-8b-q4.gguf" });
  });

  it("explains a failure and keeps the prompt", async () => {
    answer = { status: 502, body: { detail: "Ollama could not be reached." } };
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" initialValues={{ prompt: "ロボット" }} />);
    await user.click(organize());
    expect((await screen.findByRole("alert")).textContent).toContain("言語モデルを呼び出せませんでした");
    expect(promptField().value).toBe("ロボット");
  });

  it("lets the user pick another model after one fails", async () => {
    answer = { status: 502, body: { detail: "Ollama answered with an error (500)." } };
    const user = userEvent.setup();
    render(<PromptForm mediaType="image" initialValues={{ prompt: "ロボット" }} />);
    await user.click(organize());
    expect((await screen.findByRole("alert")).textContent).toContain("別のモデルを選んで");

    answer = { status: 200, body: organized };
    await user.selectOptions(screen.getByLabelText("整理に使う言語モデル"), "ollama|gemma3");
    await user.click(organize());
    await screen.findByText(organized.prompt);
    expect(sent[1].helper).toMatchObject({ model: "gemma3" });
  });

  it("is only offered for images", () => {
    render(<PromptForm mediaType="audio" />);
    expect(screen.queryByRole("button", { name: "整理する" })).toBeNull();
  });

  it("has an English entry for every framing label", () => {
    const labels = framingAxes.flatMap(({ label, options }) => [
      label,
      ...options.map((option) => option.label),
    ]);
    expect(labels.filter((label) => !(label in en))).toEqual([]);
  });
});
