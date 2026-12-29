import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { useT } from "../i18n";
import "./ImmersiveImage.css";

type Props = {
  src: string;
  alt: string;
  close: () => void;
  /** Omit at the first or last work, or when there is nothing to move to. */
  onPrevious?: () => void;
  onNext?: () => void;
};

/** One picture over the whole window. Pressing the picture enlarges it further. */
export function ImmersiveImage({ src, alt, close, onPrevious, onNext }: Props) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const focus = useRef({ x: 0.5, y: 0.5 });
  const [ratio, setRatio] = useState(1);
  const [zoomedSrc, setZoomedSrc] = useState<string>();
  const [failed, setFailed] = useState<string>();
  // Kept per picture, so moving on starts from the whole picture again.
  const zoomed = zoomedSrc === src;

  useReturnFocus();
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    const node = stage.current;
    if (!zoomed || !node) return;
    node.scrollLeft = focus.current.x * node.scrollWidth - node.clientWidth / 2;
    node.scrollTop = focus.current.y * node.scrollHeight - node.clientHeight / 2;
  }, [zoomed]);

  function toggleZoom(x = 0.5, y = 0.5) {
    focus.current = { x, y };
    setZoomedSrc(zoomed ? undefined : src);
  }

  return <dialog ref={dialog} className="immersive" aria-label={t("画像を大きく表示")}
    onCancel={event => {
      event.stopPropagation();
      close();
    }}
    onKeyDown={event => {
      // The viewer underneath listens for the same keys.
      event.stopPropagation();
      if (zoomed) return;
      if (event.key === "ArrowLeft") onPrevious?.();
      if (event.key === "ArrowRight") onNext?.();
    }}>
    <div ref={stage} className={zoomed ? "immersive__stage is-zoomed" : "immersive__stage"}
      role="group" aria-label={alt} tabIndex={zoomed ? 0 : undefined}
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      {failed === src
        ? <p role="alert">{t("画像を開けませんでした")}</p>
        : <img key={src} src={src} alt={alt} style={{ "--ratio": ratio } as CSSProperties}
          onLoad={event => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (naturalWidth && naturalHeight) setRatio(naturalWidth / naturalHeight);
          }}
          onError={() => setFailed(src)}
          onClick={event => {
            const box = event.currentTarget.getBoundingClientRect();
            toggleZoom((event.clientX - box.left) / (box.width || 1), (event.clientY - box.top) / (box.height || 1));
          }} />}
    </div>
    <div className="immersive__bar">
      <button type="button" className="secondary-button" onClick={close}>{t("戻る")}</button>
      <button type="button" className="secondary-button" aria-pressed={zoomed} disabled={failed === src}
        onClick={() => toggleZoom()}>{zoomed ? t("全体を表示") : t("さらに拡大")}</button>
    </div>
    {(onPrevious || onNext) && <div className="immersive__bar immersive__bar--bottom">
      <button type="button" className="secondary-button" disabled={!onPrevious} onClick={onPrevious}>{t("前の作品")}</button>
      <button type="button" className="secondary-button" disabled={!onNext} onClick={onNext}>{t("次の作品")}</button>
    </div>}
  </dialog>;
}
