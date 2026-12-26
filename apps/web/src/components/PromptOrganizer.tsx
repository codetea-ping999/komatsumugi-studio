import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { friendlyError } from "../lib/friendlyError";
import {
  fetchPromptHelpers,
  framingAxes,
  helperKey,
  helperLabel,
  organizePrompt,
  readStoredHelperKey,
  storeHelperKey,
  type Framing,
  type OrganizedPrompt,
  type PromptHelper,
} from "../lib/promptOrganizer";

type PromptOrganizerProps = {
  prompt: string;
  negativePrompt: string;
  /** What to organize while the prompt itself is still empty (the simple brief). */
  fallbackPrompt: string;
  modelId: string;
  disabled: boolean;
  onApply: (prompt: string, negativePrompt: string) => void;
};

type Proposal = { result: OrganizedPrompt; usedHelper: boolean };
type Texts = { prompt: string; negativePrompt: string };
type Previous = Texts & { applied: Texts };

const WITHOUT_HELPER = "none";

/** Framing choices plus "tidy up": shows a proposal, and changes nothing until it is accepted. */
export function PromptOrganizer({
  prompt,
  negativePrompt,
  fallbackPrompt,
  modelId,
  disabled,
  onApply,
}: PromptOrganizerProps) {
  const t = useT();
  const [framing, setFraming] = useState<Framing>({});
  /** null until the first look for a language model on this computer. */
  const [helpers, setHelpers] = useState<PromptHelper[] | null>(null);
  const [selectedKey, setSelectedKey] = useState(readStoredHelperKey);
  const [isWorking, setIsWorking] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [previous, setPrevious] = useState<Previous | null>(null);
  const isMounted = useRef(true);
  /** After a failure, look for servers again but keep the list to pick another model from. */
  const lookAgain = useRef(false);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const source = prompt.trim() || fallbackPrompt.trim();
  const canUndo =
    previous !== null &&
    previous.applied.prompt === prompt &&
    previous.applied.negativePrompt === negativePrompt;

  const chooseHelper = (available: PromptHelper[]): PromptHelper | null =>
    selectedKey === WITHOUT_HELPER
      ? null
      : (available.find((helper) => helperKey(helper) === selectedKey) ?? available[0] ?? null);

  const organize = async () => {
    setIsWorking(true);
    setError("");
    setProposal(null);
    try {
      // Look again while none was found: the user may have just started one.
      const available = helpers?.length && !lookAgain.current ? helpers : await fetchPromptHelpers();
      if (!isMounted.current) return;
      lookAgain.current = false;
      setHelpers(available);
      const helper = chooseHelper(available);
      const result = await organizePrompt({
        prompt: source,
        negativePrompt,
        modelId,
        framing,
        helper,
      });
      if (!isMounted.current) return;
      setProposal({ result, usedHelper: helper !== null });
    } catch (caught) {
      if (!isMounted.current) return;
      lookAgain.current = true;
      setError(friendlyError(caught instanceof Error ? caught.message : String(caught), t));
    } finally {
      if (isMounted.current) setIsWorking(false);
    }
  };

  const applyProposal = () => {
    if (!proposal) return;
    const applied = {
      prompt: proposal.result.prompt,
      negativePrompt: proposal.result.negative_prompt,
    };
    setPrevious({ prompt, negativePrompt, applied });
    onApply(applied.prompt, applied.negativePrompt);
    setProposal(null);
  };

  const undo = () => {
    if (!previous) return;
    onApply(previous.prompt, previous.negativePrompt);
    setPrevious(null);
  };

  const activeHelper = helpers ? chooseHelper(helpers) : null;

  return (
    <section className="form-section">
      <div className="form-section__header">
        <div>
          <h3>{t("構図を整える")}</h3>
          <p>{t("構図を選んで「整理する」を押すと、画像モデルに伝わりやすい順番の指示文を提案します。")}</p>
        </div>
      </div>

      <div className="field-grid">
        {framingAxes.map(({ axis, label, options }) => (
          <label key={axis} className="field-group">
            <span>{t(label)}</span>
            <select
              name={`framing-${axis}`}
              value={framing[axis] ?? ""}
              onChange={(event) =>
                setFraming((current) => ({ ...current, [axis]: event.target.value }))
              }
              disabled={disabled || isWorking}
            >
              <option value="">{t("おまかせ")}</option>
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.label)}
                </option>
              ))}
            </select>
          </label>
        ))}
        {helpers?.length ? (
          <label className="field-group field-group--full">
            <span>{t("整理に使う言語モデル")}</span>
            <select
              name="promptHelper"
              value={activeHelper ? helperKey(activeHelper) : WITHOUT_HELPER}
              onChange={(event) => {
                setSelectedKey(event.target.value);
                storeHelperKey(event.target.value);
              }}
              disabled={disabled || isWorking}
            >
              {helpers.map((helper) => (
                <option key={helperKey(helper)} value={helperKey(helper)}>
                  {helperLabel(helper)}
                </option>
              ))}
              <option value={WITHOUT_HELPER}>{t("使わない（構図の言葉だけ足す）")}</option>
            </select>
          </label>
        ) : null}
      </div>

      <div className="prompt-organizer__actions">
        <button
          type="button"
          className="secondary-button"
          onClick={() => void organize()}
          disabled={disabled || isWorking || !source}
        >
          {isWorking ? t("整理しています...") : t("整理する")}
        </button>
        {canUndo ? (
          <button type="button" className="secondary-button" onClick={undo} disabled={disabled}>
            {t("元の文に戻す")}
          </button>
        ) : null}
        <p className="field-help" role="status">
          {isWorking
            ? t("最初の 1 回は、言語モデルの読み込みで 1 分以上かかることがあります。")
            : canUndo
              ? t("プロンプトに入れました。このまま直せます。")
              : source
                ? ""
                : t("先に、作りたいものを書いてください。")}
        </p>
      </div>

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}

      {proposal ? (
        <div className="prompt-organizer__proposal" role="group" aria-label={t("整理した指示文")}>
          {proposal.result.summary_ja ? (
            <p>
              <span>{t("できあがる絵")}</span>
              {proposal.result.summary_ja}
            </p>
          ) : null}
          <p>
            <span>{t("プロンプト")}</span>
            {proposal.result.prompt}
          </p>
          {proposal.result.negative_prompt ? (
            <p>
              <span>{t("避けたい要素")}</span>
              {proposal.result.negative_prompt}
            </p>
          ) : null}
          {proposal.result.warnings.includes("japanese_left") ? (
            <p className="model-availability-note">
              {proposal.usedHelper
                ? t("日本語が残っています。もう一度整理するか、その部分を英語に直してください。")
                : t("日本語は英語に直していません。画像モデルは日本語をほとんど読み取れません。")}
            </p>
          ) : null}
          {proposal.result.warnings.includes("too_long") ? (
            <p className="model-availability-note">
              {t("長いため、後ろのほうの言葉は絵に出ないことがあります。")}
            </p>
          ) : null}
          <button type="button" className="secondary-button" onClick={applyProposal} disabled={disabled}>
            {t("この内容を使う")}
          </button>
        </div>
      ) : null}

      {helpers?.length === 0 ? (
        <p className="field-help">
          {t(
            "英語への翻訳には、このパソコンで動く言語モデルを使います。Strata、Ollama、LM Studio のどれかでモデルを起動してから、もう一度「整理する」を押してください。文章は外部に送りません。",
          )}
        </p>
      ) : activeHelper ? (
        <p className="field-help">
          {t("画像の生成でメモリが足りなくなるときは、整理のあとに言語モデルを終了してください。")}
        </p>
      ) : null}
    </section>
  );
}
