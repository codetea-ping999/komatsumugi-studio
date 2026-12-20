import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type { GlbScene } from "../lib/glbScene";
import { useT } from "../i18n";

type GlbViewerProps = {
  /** URL of the asset's GLB, or null when the asset has no servable output. */
  url: string | null;
};

type Source = { kind: "asset"; url: string } | { kind: "file"; file: File };
type Status = "loading" | "ready" | "error";

const ROTATE_STEP = Math.PI / 12;
const ZOOM_STEP = 0.8;

/**
 * Interactive view of a GLB. Nothing is downloaded until the user asks for it.
 * A file picked from disk is read in the browser and never sent anywhere.
 */
export function GlbViewer({ url }: GlbViewerProps) {
  const t = useT();
  const [source, setSource] = useState<Source | null>(null);
  // Bumped on every open, so asking again after an error starts a fresh load.
  const [attempt, setAttempt] = useState(0);
  const open = (next: Source) => {
    setSource(next);
    setAttempt((count) => count + 1);
  };
  const fileInput = useRef<HTMLInputElement>(null);

  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      open({ kind: "file", file });
    }
    // Allow picking the same file again after closing.
    event.target.value = "";
  };

  return (
    <div className="glb-viewer">
      <div className="glb-viewer__toolbar">
        {url ? (
          <button
            type="button"
            className="secondary-button"
            aria-pressed={source?.kind === "asset"}
            onClick={() => open({ kind: "asset", url })}
          >
            {t("回して見る")}
          </button>
        ) : null}
        <button
          type="button"
          className="secondary-button"
          onClick={() => fileInput.current?.click()}
        >
          {t("手元の GLB を開く")}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".glb,model/gltf-binary"
          aria-label={t("手元の GLB を開く")}
          onChange={pickFile}
          hidden
        />
        {source ? (
          <button type="button" className="secondary-button" onClick={() => setSource(null)}>
            {t("ビューアを閉じる")}
          </button>
        ) : null}
      </div>
      {source ? (
        <GlbStage
          key={attempt}
          source={source}
        />
      ) : null}
    </div>
  );
}

async function readSource(source: Source, signal: AbortSignal): Promise<ArrayBuffer> {
  if (source.kind === "file") {
    return source.file.arrayBuffer();
  }
  const response = await fetch(source.url, { signal });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.arrayBuffer();
}

function GlbStage({ source }: { source: Source }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<GlbScene | null>(null);
  const [status, setStatus] = useState<Status>("loading");

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const [{ createGlbScene }, data] = await Promise.all([
        import("../lib/glbScene"),
        readSource(source, controller.signal),
      ]);
      if (controller.signal.aborted || !canvas.current) {
        return;
      }
      const created = await createGlbScene(canvas.current, data);
      if (controller.signal.aborted) {
        created.dispose();
        return;
      }
      scene.current = created;
      setStatus("ready");
    };
    load().catch(() => {
      if (!controller.signal.aborted) {
        setStatus("error");
      }
    });
    return () => {
      controller.abort();
      scene.current?.dispose();
      scene.current = null;
    };
  }, [source]);

  const disabled = status !== "ready";

  return (
    <div className="glb-viewer__stage">
      {source.kind === "file" ? (
        <p className="sidebar-copy glb-viewer__name">{source.file.name}</p>
      ) : null}
      {status === "error" ? (
        <p className="error-banner" role="alert">
          {t("3D を表示できませんでした。ファイルが GLB か、端末で WebGL が使えるかを確認してください。")}
        </p>
      ) : null}
      {status === "loading" ? <p role="status">{t("3D を読み込んでいます…")}</p> : null}
      <canvas
        ref={canvas}
        className="glb-viewer__canvas"
        role="img"
        aria-label={t("3D ビュー")}
        hidden={status === "error"}
      />
      {status === "error" ? null : (
        <>
          <div className="glb-viewer__toolbar" role="group" aria-label={t("視点の操作")}>
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => scene.current?.rotate(-ROTATE_STEP)}
            >
              {t("← 左へ回す")}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => scene.current?.rotate(ROTATE_STEP)}
            >
              {t("右へ回す →")}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => scene.current?.zoom(ZOOM_STEP)}
            >
              {t("拡大")}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => scene.current?.zoom(1 / ZOOM_STEP)}
            >
              {t("縮小")}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => scene.current?.reset()}
            >
              {t("視点を戻す")}
            </button>
          </div>
          <p className="sidebar-copy">{t("ドラッグで回転、ホイールやピンチで拡大・縮小できます。")}</p>
        </>
      )}
    </div>
  );
}
