import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { copyText } from "../lib/copyText";
import "./CopyPromptButton.css";

/** Mount with a key per work, so one work's message never shows on another. */
export function CopyPromptButton({ prompt }: { prompt: string }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("idle"), 3000);
    return () => clearTimeout(timer);
  }, [state]);

  if (!prompt.trim()) return null;
  return <div className="copy-prompt" ref={root}>
    <button type="button" className="secondary-button"
      onClick={async () => setState(await copyText(prompt, root.current!) ? "copied" : "failed")}>
      {t("プロンプトをコピー")}</button>
    <span role="status">{state === "copied" ? t("✓ コピーしました") : ""}</span>
    {state === "failed" && <label className="field-group" role="alert">
      <span>{t("コピーできませんでした。下の文を選んでコピーしてください。")}</span>
      <textarea readOnly rows={3} value={prompt} onFocus={event => event.target.select()} />
    </label>}
  </div>;
}
