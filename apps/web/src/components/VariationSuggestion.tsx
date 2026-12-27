import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { friendlyError } from "../lib/friendlyError";
import {
  chosenHelper,
  fetchVariationPlan,
  lookLabels,
  type VariationPlan,
} from "../lib/variationPlan";

type VariationSuggestionProps = {
  assetId: string;
  disabled: boolean;
  onCreate: (plan: VariationPlan) => void;
};

/** Suggests another angle and light for this image; nothing is made until it is accepted. */
export function VariationSuggestion({ assetId, disabled, onCreate }: VariationSuggestionProps) {
  const t = useT();
  const [suggestion, setSuggestion] = useState<{ plan: VariationPlan; askedHelper: boolean } | null>(
    null,
  );
  const [isWorking, setIsWorking] = useState(false);
  const [error, setError] = useState("");
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const suggest = async () => {
    setIsWorking(true);
    setError("");
    try {
      const helper = chosenHelper();
      const plan = await fetchVariationPlan(assetId, suggestion?.plan.look, helper);
      if (isMounted.current) setSuggestion({ plan, askedHelper: helper !== null });
    } catch (caught) {
      if (isMounted.current) {
        setError(friendlyError(caught instanceof Error ? caught.message : String(caught), t));
      }
    } finally {
      if (isMounted.current) setIsWorking(false);
    }
  };

  const plan = suggestion?.plan;
  return (
    <details
      className="form-section variation-suggestion"
      onToggle={(event) => {
        if (event.currentTarget.open && !suggestion && !isWorking) void suggest();
      }}
    >
      <summary>
        <strong>{t("構図と光を変えた案")}</strong>
        <span>{t("この画像の設定をもとに、次の1枚を提案します。")}</span>
      </summary>
      {plan ? (
        <div className="variation-suggestion__plan">
          <strong>{t(lookLabels[plan.look] ?? plan.look)}</strong>
          <small className="field-help">
            {plan.used_helper
              ? t("このパソコンの言語モデルが選びました。")
              : suggestion.askedHelper
                ? t("言語モデルから答えを得られなかったため、用意した案から選びました。")
                : t("用意した案から選びました。")}
            {plan.lora_scale === null
              ? null
              : ` ${t("LoRA の強さ {scale}", { scale: plan.lora_scale })}`}
          </small>
          <div className="asset-path">
            <span>{t("送信するプロンプト")}</span>
            <code>{plan.prompt}</code>
          </div>
        </div>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <p role="status" className="field-help">
        {isWorking ? t("案を考えています...") : ""}
      </p>
      <div className="asset-actions">
        <button
          type="button"
          className="dock-submit"
          disabled={disabled || isWorking || !plan}
          onClick={() => plan && onCreate(plan)}
        >
          {t("この設定で1枚作る")}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={disabled || isWorking}
          onClick={() => void suggest()}
        >
          {plan ? t("別の提案") : t("提案を見る")}
        </button>
      </div>
    </details>
  );
}
