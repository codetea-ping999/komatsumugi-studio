import { useEffect, useRef, useState, type ReactNode } from "react";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { useT } from "../i18n";
import type { GalleryItemResponse } from "../studio";
import { createOutputUrl } from "../studioClient";
import { FavoriteButton, type FavoriteChange } from "./FavoriteButton";
import { OutputThumbnail } from "./MediaPreview";

type Props = {
  items: GalleryItemResponse[];
  initial: number;
  close: () => void;
  inspect: (id: string) => void;
  renderTag: (tag: string) => ReactNode;
  disabled: boolean;
  onFavoriteChange: FavoriteChange;
};

export function GalleryViewer({ items, initial, close, inspect, renderTag, disabled, onFavoriteChange }: Props) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, move] = useState(initial);
  const [failed, setFailed] = useState<string>();
  const item = items[index];
  const title = item.batch_label || item.prompt;
  const src = createOutputUrl(item.output_path || item.preview_path);
  const start = Math.max(0, Math.min(index - 1, items.length - 3));

  useReturnFocus();
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return <dialog ref={dialog} className="gallery-viewer" aria-labelledby="viewer-title"
    onCancel={close} onKeyDown={event => {
      if (event.key === "ArrowLeft" && index > 0) move(index - 1);
      if (event.key === "ArrowRight" && index + 1 < items.length) move(index + 1);
    }}>
    <div className="gallery-actions">
      <button type="button" className="secondary-button" onClick={close}>{t("一覧に戻る")}</button>
      <span aria-live="polite">{t("このページの作品")} {index + 1} / {items.length}</span>
    </div>
    <div className="gallery-viewer-body">
      <div className="gallery-canvas">
        {src && failed !== src
          ? <img key={src} src={src} alt={title} onError={() => setFailed(src)} />
          : <p role="alert">{t("画像を開けませんでした")}</p>}
      </div>
      <aside>
        <h2 id="viewer-title">{title}</h2>
        {item.project_name && <span>{item.project_name}</span>}
        <FavoriteButton key={item.asset_id} item={item} onChange={onFavoriteChange} />
        <details>
          <summary>{t("生成情報")}</summary>
          <dl>
            <dt>{t("モデル")}</dt>
            <dd>{item.model_id && item.model_id !== "default" ? item.model_id : t("記録なし")}</dd>
            <dt>{t("プロンプト")}</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{item.prompt || t("記録なし")}</dd>
          </dl>
        </details>
        <div className="gallery-chips">{item.tags?.map(renderTag)}</div>
        {items.length > 1 && <>
          <strong>{t("前後の作品")}</strong>
          <div className="gallery-neighbors">
            {items.slice(start, start + 3).map((other, i) =>
              <button type="button" key={other.asset_id} aria-pressed={start + i === index}
                aria-label={other.batch_label || other.prompt} onClick={() => move(start + i)}>
                <OutputThumbnail mediaType="image" outputPath={other.preview_path} />
              </button>)}
          </div>
          <div className="gallery-actions">
            <button type="button" className="secondary-button" disabled={!index}
              onClick={() => move(index - 1)}>{t("前の作品")}</button>
            <button type="button" className="secondary-button" disabled={index + 1 >= items.length}
              onClick={() => move(index + 1)}>{t("次の作品")}</button>
          </div>
        </>}
        <button type="button" className="primary-button" disabled={disabled}
          onClick={() => { close(); inspect(item.asset_id); }}>{t("判定・再利用・書き出し")}</button>
      </aside>
    </div>
  </dialog>;
}
