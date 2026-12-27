import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { createGamePack, type GameEngine, type GamePackResponse } from "../lib/gamePack";
import { activeRuntimeName, createOutputUrl } from "../studioClient";
import "./GalleryBrowser.css";
import "./GamePackDialog.css";

const engines: { value: GameEngine; label: string; note: string }[] = [
  { value: "unity", label: "Unity", note: "GLB を読むには、Unity に glTFast を入れておきます。" },
  { value: "unreal", label: "Unreal Engine", note: "名前と法線マップを Unreal 向けに直します。音は WAV だけ入ります。" },
  { value: "godot", label: "Godot", note: "動画は Godot が MP4 を読めないので入りません。" },
];

function formatSize(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Bundles the selected works, or the whole project, into one ZIP for a game engine. */
export function GamePackDialog({ assetIds, projectId, projectName, done }: {
  assetIds: string[];
  projectId: string;
  projectName: string | null;
  done: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [engine, setEngine] = useState<GameEngine>("unity");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<GamePackResponse>();

  useEffect(() => {
    const node = dialog.current;
    return () => { if (node?.open) node.close(); };
  }, []);

  const hasScope = assetIds.length > 0 || Boolean(projectId);
  const url = createOutputUrl(result?.pack_path);

  function open() {
    setName(projectName ?? "");
    setError("");
    setResult(undefined);
    dialog.current?.showModal();
  }

  async function execute() {
    if (busy || !hasScope) return;
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      setResult(await createGamePack({
        engine,
        name: name.trim(),
        ...(assetIds.length ? { asset_ids: assetIds } : { project_id: projectId }),
      }));
      done();
    } catch (reason) {
      const code = (reason as { code?: unknown } | null)?.code;
      setError(code === "game_pack_empty"
        ? t("このエンジンで使える作品がありませんでした。別の作品かエンジンを選んでください。")
        : code === "game_pack_too_large"
          ? t("一度にまとめられるのは 500 件までです。「選択して一括操作」で作品を選んでください。")
          : t("ゲーム用に書き出せませんでした。もう一度お試しください。"));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" aria-haspopup="dialog" onClick={open}>{t("ゲーム用に書き出す")}</button>
    <dialog ref={dialog} className="gallery-editor game-pack" aria-labelledby="game-pack-heading"
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <form onSubmit={event => { event.preventDefault(); void execute(); }}>
        <h2 id="game-pack-heading">{t("ゲーム用に書き出す")}</h2>
        <p>{assetIds.length
          ? t("選んだ {count} 件を、1 つの ZIP にまとめます。", { count: assetIds.length })
          : projectId
            ? t("「{name}」の作品をすべて、1 つの ZIP にまとめます。画像、音、動画、3D も一緒に入ります。", { name: projectName ?? "" })
            : t("画面上部でプロジェクトを選ぶか、「選択して一括操作」で作品を選ぶと、まとめて書き出せます。")}</p>
        {hasScope && <>
          <label className="field-group">
            <span>{t("使うゲームエンジン")}</span>
            <select value={engine} disabled={busy} aria-describedby="game-pack-engine-note"
              onChange={event => { setEngine(event.target.value as GameEngine); setResult(undefined); }}>
              {engines.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
            <small id="game-pack-engine-note" className="field-help">
              {t(engines.find(item => item.value === engine)?.note ?? "")}</small>
          </label>
          <label className="field-group">
            <span>{t("まとめの名前（任意）")}</span>
            <input autoComplete="off" maxLength={80} value={name} disabled={busy}
              onChange={event => setName(event.target.value)} />
          </label>
        </>}
        {error && <p role="alert">{error}</p>}
        <div role="status" className="game-pack__status">
          {busy && t("書き出しています…")}
          {result && <>
            <strong>{t("✓ {count} 件をまとめました（{size}）", { count: result.asset_count, size: formatSize(result.size_bytes) })}</strong>
            <span>{t("保存先")}</span>
            <code>{result.pack_path}</code>
            <span>{t("取り込み方は、ZIP の中の README.md に書いてあります。")}</span>
          </>}
        </div>
        {result && result.non_commercial.length > 0 && <PackNotes warning
          title={t("! 商用利用できないモデルの作品が {count} 件あります", { count: result.non_commercial.length })}
          items={result.non_commercial} />}
        {result && result.unknown_terms.length > 0 && <PackNotes
          title={t("利用条件をスタジオが知らない作品が {count} 件あります", { count: result.unknown_terms.length })}
          items={result.unknown_terms} />}
        {result && result.skipped.length > 0 && <PackNotes
          title={t("入らなかった作品が {count} 件あります", { count: result.skipped.length })}
          items={result.skipped.map(item => `${item.title}: ${item.reason === "missing_file"
            ? t("ファイルが見つかりません")
            : t("このエンジンは {format} を読めません", { format: item.format.toUpperCase() })}`)} />}
        <div className="gallery-actions">
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => dialog.current?.close()}>{t("閉じる")}</button>
          {result && url && activeRuntimeName() === "browser"
            && <a className="secondary-button" href={url} download>{t("ZIP をダウンロード")}</a>}
          {hasScope && <button className="primary-button" disabled={busy}>
            {busy ? t("書き出し中…") : result ? t("もう一度書き出す") : t("書き出す")}</button>}
        </div>
      </form>
    </dialog>
  </>;
}

function PackNotes({ title, items, warning = false }: { title: string; items: string[]; warning?: boolean }) {
  return <details className={`game-pack__notes${warning ? " is-warning" : ""}`} open={warning}>
    <summary>{title}</summary>
    <ul>{items.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
  </details>;
}
