import { useRef, useState, type FormEvent } from "react";
import { useT } from "../i18n";
import type { CreateJobResponse, ModelsResponse, ModelSummary } from "../studio";
import { requestJson } from "../studioClient";

type Props = {
  assetId: string;
  projectId: string | null;
  disabled?: boolean;
  onJobAccepted: (jobId: string) => void;
};

export function GalleryImageToVideoPanel({ assetId, projectId, disabled, onJobAccepted }: Props) {
  const t = useT();
  const [catalog, setCatalog] = useState<ModelSummary[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const availableModel = catalog?.find((model) => model.is_available);
  const unavailableModel = catalog?.[0];

  async function checkModels() {
    setCatalog(null);
    setError(null);
    setChecking(true);
    try {
      const response = await requestJson<ModelsResponse>("/models?media_type=video");
      setCatalog(response.models.filter((model) => model.task_type === "image-to-video"));
    } catch {
      setError(t("画像から動画を作れるモデルを確認できませんでした。"));
    } finally {
      setChecking(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const motion = prompt.trim();
    if (!motion || !availableModel || disabled || accepted || submittingRef.current) return;

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const job = await requestJson<CreateJobResponse>("/generate/image-to-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_asset_id: assetId,
          ...(projectId ? { project_id: projectId } : {}),
          model_id: availableModel.id,
          prompt: motion,
        }),
      });
      if (typeof job?.job_id !== "string" || !job.job_id.trim()) {
        throw new Error(t("動画のジョブ番号を確認できませんでした。ジョブ一覧を確認してください。"));
      }
      setAccepted(true);
      onJobAccepted(job.job_id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("動画の生成を受け付けられませんでした。"));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="form-section" aria-label={t("画像から動画を作る")}>
      <div className="form-section__header">
        <div>
          <h3>{t("画像から動画を作る")}</h3>
          <p>{t("選んだ画像を最初のフレームに使います。")}</p>
        </div>
      </div>
      {!availableModel ? (
        <>
          <div className="preset-row">
            <button type="button" className="secondary-button" onClick={() => void checkModels()} disabled={disabled || checking}>
              {catalog || error ? t("モデルを再確認") : t("利用できる動画モデルを確認")}
            </button>
          </div>
          {checking ? <p role="status">{t("対応モデルを確認中…")}</p> : null}
          {catalog ? (
            <p role="status" className="model-availability-note">
              {t("この端末で利用できる画像→動画モデルはありません。絵コンテや文章からの生成には切り替えません。")}
              {unavailableModel?.availability_message ? ` ${unavailableModel.availability_message}` : ""}
            </p>
          ) : null}
        </>
      ) : (
        <form className="prompt-form" onSubmit={(event) => void submit(event)}>
          <p className="field-help">{t("使用モデル：{model}", { model: availableModel.display_name })}</p>
          <label className="field-group">
            <span>{t("動きの指示")}</span>
            <textarea rows={3} value={prompt} onChange={(event) => setPrompt(event.target.value)} disabled={disabled || submitting || accepted} />
          </label>
          <div className="form-actions">
            <button type="submit" disabled={disabled || submitting || accepted || !prompt.trim()}>{t("この画像を動画にする")}</button>
          </div>
          {submitting ? <p role="status">{t("生成を受け付けています…")}</p> : null}
          {accepted ? <p role="status">{t("生成を受け付けました。順番に処理します。")}</p> : null}
        </form>
      )}
      {error ? <p role="alert" className="error-banner">{error}</p> : null}
    </section>
  );
}
