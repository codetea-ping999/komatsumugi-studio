import { useEffect, useRef } from "react";
import { useBackdropClose } from "../hooks/useBackdropClose";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { useT } from "../i18n";
import type { ModelOption } from "./promptFormTypes";

const taskLabels: Record<string, string> = {
  "text-to-image": "言葉から画像",
  "text-to-music": "言葉から音楽",
  "text-to-speech": "文章の読み上げ",
  "text-to-video": "言葉から動画",
  "image-to-video": "画像から動画",
  "text-to-3d": "言葉から 3D",
};

/** What one model is. `model` is undefined while loading and null when unknown. */
export function ModelDetailsDialog({ id, model, failed, retry, showWorks, close }: {
  id: string;
  model: ModelOption | null | undefined;
  failed: boolean;
  retry: () => void;
  showWorks: () => void;
  close: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useBackdropClose(close);
  useReturnFocus();
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const { width, height, steps } = model?.defaultParams ?? {};
  const rows: [string, string | null | undefined][] = model ? [
    [t("できること"), model.taskType && t(taskLabels[model.taskType] ?? model.taskType)],
    [t("特徴"), model.tags.join("、")],
    [t("標準の大きさ"), typeof width === "number" && typeof height === "number" ? `${width} × ${height}` : null],
    [t("標準のステップ数"), typeof steps === "number" ? String(steps) : null],
    [t("合う LoRA"), model.loraBaseModel],
    [t("状態"), model.isAvailable ? t("このパソコンで使えます") : t("このパソコンにはまだ入っていません")],
    ["ID", model.id],
  ] : [["ID", id]];

  return <dialog ref={dialog} className="gallery-editor model-details" aria-labelledby="model-details-heading"
    onCancel={close} {...backdrop}>
    <div className="gallery-actions">
      <h2 id="model-details-heading">{model?.displayName ?? id}</h2>
      <button type="button" className="secondary-button" onClick={close}>{t("閉じる")}</button>
    </div>
    {failed ? <div role="alert">{t("モデルの情報を読み込めませんでした。")}
      <button type="button" className="secondary-button" onClick={retry}>{t("再試行")}</button></div>
      : model === undefined ? <p role="status">{t("読み込み中…")}</p>
      : model === null ? <p>{t("このモデルは今の一覧にありません。名前が変わったか、外されたモデルです。")}</p> : null}
    <dl>
      {rows.filter(([, value]) => value).map(([name, value]) => <div key={name}>
        <dt>{name}</dt><dd>{value}</dd></div>)}
      {model?.download && <div>
        <dt>{t("利用条件")}</dt>
        <dd>{model.download.licenseName}（{model.download.commercialUse ? t("商用利用可") : t("商用利用不可")}）
          {model.download.licenseUrl.startsWith("https://") &&
            <a href={model.download.licenseUrl} target="_blank" rel="noreferrer">{t("全文を読む")}</a>}</dd>
      </div>}
    </dl>
    <button type="button" className="secondary-button" onClick={showWorks}>{t("このモデルの作品を見る")}</button>
  </dialog>;
}
