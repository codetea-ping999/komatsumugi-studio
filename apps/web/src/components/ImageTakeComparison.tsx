import { useEffect, useState } from "react";
import { useT } from "../i18n";
import type { GalleryAssetDetailResponse } from "../studio";
import { createOutputUrl, requestJson } from "../studioClient";
import "./ImageTakeComparison.css";

type Props = { detail: GalleryAssetDetailResponse; sourceId: string };
type LoadResult =
  | { sourceId: string; source: GalleryAssetDetailResponse }
  | { sourceId: string; source: null };

function seedOf(asset: GalleryAssetDetailResponse): string | null {
  if (typeof asset.seed_decimal === "string" && /^-?\d+$/.test(asset.seed_decimal)) {
    return asset.seed_decimal;
  }
  const legacy = asset.seed ?? asset.request_snapshot?.seed;
  return typeof legacy === "number" && Number.isSafeInteger(legacy) ? String(legacy) : null;
}

export function ImageTakeComparison({ detail, sourceId }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<LoadResult>();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void requestJson<GalleryAssetDetailResponse>(
      `/gallery/${encodeURIComponent(sourceId)}`,
      { signal: controller.signal },
    ).then((source) => {
      if (!controller.signal.aborted) {
        setLoad({ sourceId, source: source.media_type === "image" ? source : null });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setLoad({ sourceId, source: null });
    });
    return () => controller.abort();
  }, [open, sourceId]);

  const response = load?.sourceId === sourceId ? load : undefined;

  function card(asset: GalleryAssetDetailResponse, heading: string) {
    const src = createOutputUrl(asset.preview_path || asset.output_path);
    const seed = seedOf(asset);
    return (
      <figure className="take-comparison__card" aria-label={heading}>
        <figcaption>{heading}</figcaption>
        {src
          ? <img alt={heading} src={src} loading="lazy" />
          : <p>{t("画像を開けませんでした")}</p>}
        <dl>
          <div><dt>{t("モデル")}</dt><dd>{asset.model_id || t("記録なし")}</dd></div>
          <div><dt>{t("シード")}</dt><dd>{seed === null ? t("記録なし") : seed}</dd></div>
        </dl>
      </figure>
    );
  }

  return (
    <details className="take-comparison" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("元の作品と見比べる")}</summary>
      {open && (!response
        ? <p role="status">{t("比較用の画像を読み込んでいます。")}</p>
        : response.source
          ? <div className="take-comparison__grid">
              {card(response.source, t("元の作品"))}
              {card(detail, t("今回の別テイク"))}
            </div>
          : <p role="status">{t("元の作品を開けませんでした。")}</p>
      )}
    </details>
  );
}
