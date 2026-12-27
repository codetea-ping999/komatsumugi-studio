import { useState } from "react";
import { useT } from "../i18n";
import type { GalleryItemResponse } from "../studio";
import { requestJson } from "../studioClient";
import "./FavoriteButton.css";

export type FavoriteChange = (assetId: string, favorite: boolean) => void;

type Props = {
  item: Pick<GalleryItemResponse, "asset_id" | "favorite" | "prompt" | "batch_label">;
  onChange: FavoriteChange;
  /** Show only the heart, for a card where the title is already beside it. */
  compact?: boolean;
};

/** One-press like for a finished work. The heart answers before the save returns. */
export function FavoriteButton({ item, onChange, compact = false }: Props) {
  const t = useT();
  const [pending, setPending] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const favorite = pending ?? item.favorite ?? false;
  const title = item.batch_label || item.prompt;

  async function toggle(): Promise<void> {
    if (pending !== null) return;
    const next = !favorite;
    setPending(next);
    setFailed(false);
    try {
      const saved = await requestJson<GalleryItemResponse>(
        `/gallery/${encodeURIComponent(item.asset_id)}/favorite`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ favorite: next }),
        },
      );
      onChange(item.asset_id, saved.favorite ?? next);
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className={`favorite ${compact ? "favorite--compact" : ""}`}>
      <button
        type="button"
        className="favorite__button"
        aria-pressed={favorite}
        aria-label={compact ? t("「{title}」のお気に入り", { title }) : undefined}
        title={compact ? t("お気に入り") : undefined}
        onClick={() => void toggle()}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path d="M12 20.5 4.2 12.9a5 5 0 0 1 7.1-7.1l.7.7.7-.7a5 5 0 0 1 7.1 7.1z" />
        </svg>
        {compact ? null : <span>{t("お気に入り")}</span>}
      </button>
      {failed ? (
        <span role="alert" className="favorite__error">
          {t("お気に入りを保存できませんでした。もう一度押してください。")}
        </span>
      ) : null}
    </div>
  );
}
