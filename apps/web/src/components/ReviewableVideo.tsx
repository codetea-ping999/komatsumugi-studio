import { useEffect, useId, useRef, useState } from "react";
import { useT } from "../i18n";
import { mountReviewLight } from "../lib/reviewLight";
import { bindReviewRect } from "../lib/reviewRect";
import "./reviewableVideo.css";

const phaseLabels = { ready: "未再生", playing: "再生中", waiting: "読み込み中", paused: "一時停止", ended: "再生終了" } as const;
type Phase = keyof typeof phaseLabels;

export function ReviewableVideo({src, poster, title, onError}: {src:string;poster:string|null;title:string;onError:()=>void}) {
  const t = useT();
  const hintId = useId();
  const media = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [phase, setPhase] = useState<Phase>("ready");
  const [active, setActive] = useState(false);
  const [supported, setSupported] = useState(true);
  const [suspended, setSuspended] = useState(false);
  useEffect(() => {
    if (!active || !canvas.current || !media.current) return;
    const surface = canvas.current;
    const light = mountReviewLight(surface);
    const unavailable = () => { setActive(false); setSupported(false); };
    if (!light) { unavailable(); return; }
    surface.addEventListener("webglcontextlost", unavailable);
    const detach = bindReviewRect(media.current,surface,light.draw,unavailable,setSuspended);
    return () => { surface.removeEventListener("webglcontextlost", unavailable); detach(); light.dispose(); };
  }, [active]);
  return <>
    <div className="stage-surface stage-surface--hero">
      <video controls muted playsInline preload="metadata" ref={media} src={src} poster={poster ?? undefined} aria-label={title}
        onPlaying={() => setPhase("playing")}
        onWaiting={() => { if (media.current && !media.current.paused) setPhase("waiting"); }}
        onPause={() => setPhase(media.current?.ended ? "ended" : "paused")}
        onEnded={() => setPhase("ended")} onEmptied={() => setPhase("ready")} onError={onError}/>
      {active && <canvas aria-hidden="true" ref={canvas} width={320} height={180} className="preview-review-light"/>}
    </div>
    <div className="preview-review-tools">
      <button type="button" className="secondary-button" aria-pressed={active} aria-disabled={!supported} aria-describedby={hintId}
        onClick={() => { if (supported) setActive(value => !value); }}>{t("光の比較")}</button>
      <span data-testid="review-phase">{t(phaseLabels[phase])}</span>
      <small id={hintId} role="status">{t(!supported ? "この端末では光の比較を使えません。元の動画を表示しています。" : active && suspended ? "全画面・ピクチャーインピクチャーでは光の比較を休止します。" : "プレビューのみ。書き出しには反映しません。")}</small>
    </div>
  </>;
}
