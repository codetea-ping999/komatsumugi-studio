import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import {
  addWord,
  fetchFavoriteInsights,
  hasWord,
  suggestPrompt,
  type FavoriteInsights,
} from "../lib/favoriteInsights";
import type { MediaType, ModelOption } from "./promptFormTypes";
import "./FavoriteSuggestions.css";

type Props = {
  mediaType: MediaType;
  prompt: string;
  modelId: string;
  modelOptions: ModelOption[];
  disabled: boolean;
  onPrompt: (prompt: string) => void;
  onModel: (modelId: string) => void;
};

/** Below this many favorites the counts are more chance than taste. */
const ENOUGH_FAVORITES = 5;

/** Ideas for the next work from the ones already marked as favorites. Nothing is generated here. */
export function FavoriteSuggestions({
  mediaType,
  prompt,
  modelId,
  modelOptions,
  disabled,
  onPrompt,
  onModel,
}: Props) {
  const t = useT();
  const [insights, setInsights] = useState<FavoriteInsights | null>(null);
  const [failed, setFailed] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [turn, setTurn] = useState(0);
  const [change, setChange] = useState<{ before: string; after: string } | null>(null);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  function load(): void {
    setFailed(false);
    fetchFavoriteInsights(mediaType)
      .then((next) => {
        if (isMounted.current) setInsights(next);
      })
      .catch(() => {
        if (isMounted.current) setFailed(true);
      });
  }

  function apply(after: string): void {
    setChange({ before: prompt, after });
    onPrompt(after);
  }

  const suggestion = insights ? suggestPrompt(insights, turn) : null;

  function renderBody() {
    if (failed) {
      return (
        <div role="alert" className="favorite-ideas__row">
          <span>{t("お気に入りを読み込めませんでした。")}</span>
          <button type="button" className="secondary-button" onClick={load}>
            {t("再試行")}
          </button>
        </div>
      );
    }
    if (!insights) return <p role="status">{t("読み込み中…")}</p>;
    if (insights.favorite_total === 0) {
      return (
        <p className="field-help">
          {t("お気に入りがまだありません。できた作品のハートを押すと、ここに提案が出ます。")}
        </p>
      );
    }
    return (
      <>
        <p className="field-help">
          {t("お気に入り {count} 件から数えています。", { count: insights.favorite_total })}
          {insights.favorite_total < ENOUGH_FAVORITES
            ? ` ${t("まだ少ないので、目安として見てください。")}`
            : null}
        </p>
        {suggestion ? (
          <div className="favorite-ideas__group">
            <h4>{t("次の 1 作の案")}</h4>
            <p className="favorite-ideas__prompt">{suggestion}</p>
            <div className="favorite-ideas__row">
              <button
                type="button"
                className="secondary-button"
                disabled={disabled || suggestion === prompt}
                onClick={() => apply(suggestion)}
              >
                {t("入力欄に入れる")}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={disabled}
                onClick={() => setTurn((current) => current + 1)}
              >
                {t("別の案")}
              </button>
              {change && change.after === prompt ? (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={disabled}
                  onClick={() => {
                    onPrompt(change.before);
                    setChange(null);
                  }}
                >
                  {t("元に戻す")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        {insights.words.length > 0 ? (
          <div className="favorite-ideas__group">
            <h4>{t("お気に入りに多い言葉")}</h4>
            <div className="favorite-ideas__row">
              {insights.words.map((word) => {
                const used = hasWord(prompt, word.name);
                return (
                  <button
                    key={word.name}
                    type="button"
                    className="secondary-button"
                    disabled={disabled || used}
                    title={t("お気に入り {count} 件で使用", { count: word.favorites })}
                    onClick={() => apply(addWord(prompt, word.name))}
                  >
                    {used ? "✓" : "+"} {word.name}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        <div className="favorite-ideas__group">
          <h4>{t("お気に入りに多いモデル")}</h4>
          <ul>
            {insights.models.map((row) => {
              const option = modelOptions.find((model) => model.id === row.name);
              return (
                <li key={row.name}>
                  <span>
                    <strong>{option?.displayName ?? row.name}</strong>
                    <small>
                      {t("作った {works} 件のうち {favorites} 件がお気に入り", {
                        works: row.works,
                        favorites: row.favorites,
                      })}
                    </small>
                  </span>
                  {row.name === modelId ? (
                    <small>{t("選択中")}</small>
                  ) : option?.isAvailable ? (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={disabled}
                      aria-label={t("{model} を使う", { model: option.displayName })}
                      onClick={() => onModel(row.name)}
                    >
                      {t("使う")}
                    </button>
                  ) : (
                    <small>{t("今は使えません")}</small>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </>
    );
  }

  return (
    <details
      className="form-section favorite-ideas"
      onToggle={(event) => {
        // Reopening refreshes the counts, so a heart pressed meanwhile shows up.
        setIsOpen(event.currentTarget.open);
        if (event.currentTarget.open) load();
      }}
    >
      <summary>
        <strong>{t("お気に入りから提案")}</strong>
        <span>{t("ハートを付けた作品に多いモデルと言葉から、次の案を出します")}</span>
      </summary>
      {isOpen ? <div className="favorite-ideas__body">{renderBody()}</div> : null}
    </details>
  );
}
