import { useEffect, useRef, useState, type FormEvent } from "react";
import { useT } from "../i18n";
import { terminalStatuses } from "../studio";
import { jobStatusLabel } from "../lib/jobStatus";
import type { CreateJobResponse, GalleryAssetDetailResponse, JobResponse } from "../studio";
import { createOutputUrl, requestJson } from "../studioClient";
import type { ModelOption } from "./promptFormTypes";

const STORAGE_KEY = "creative-ai-studio.image-edit-job";
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function readTrackedJob(): string | null {
  try {
    const id = window.sessionStorage.getItem(STORAGE_KEY);
    return id && /^job_[0-9a-f]+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function rememberJob(id: string | null) {
  try {
    if (id) window.sessionStorage.setItem(STORAGE_KEY, id);
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // This tab still tracks the job when browser storage is unavailable.
  }
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Unable to read the image file."));
    reader.onload = () => {
      const parts = typeof reader.result === "string" ? reader.result.split(",", 2) : [];
      if (!parts[1]) reject(new Error("Unable to read the image file."));
      else resolve(parts[1]);
    };
    reader.readAsDataURL(file);
  });
}

type Props = {
  source: GalleryAssetDetailResponse | null;
  projectId: string | null;
  models: ModelOption[];
  disabled?: boolean;
  onCompleted: (jobId: string) => void;
};

export function ImageEditPanel({ source, projectId, models, disabled, onCompleted }: Props) {
  const t = useT();
  const eligible = models.filter((m) => m.isAvailable && m.supportsImageEdit === true);
  const [selectedModel, setSelectedModel] = useState("");
  const modelId = eligible.some((m) => m.id === selectedModel)
    ? selectedModel
    : eligible.find((m) => m.isDefault)?.id ?? eligible[0]?.id ?? "";
  const [instruction, setInstruction] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const [jobId, setJobId] = useState(readTrackedJob);
  const [job, setJob] = useState<JobResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [pollRevision, setPollRevision] = useState(0);
  const completed = useRef(onCompleted);
  useEffect(() => { completed.current = onCompleted; }, [onCompleted]);

  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await requestJson<JobResponse>(`/jobs/${encodeURIComponent(jobId)}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setJob(next);
        setReconnecting(false);
        if (next.status === "succeeded") {
          completed.current(next.id);
        } else if (!terminalStatuses.has(next.status)) {
          timer = window.setTimeout(() => void poll(), 2000);
        }
      } catch {
        if (!controller.signal.aborted) setReconnecting(true);
      }
    };
    void poll();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [jobId, pollRevision]);

  const tracking = Boolean(jobId && (!job || !terminalStatuses.has(job.status)));
  const canSubmit = !disabled && !submitting && !tracking
    && Boolean(modelId && instruction.trim() && (file || source));
  const output = job?.status === "succeeded" ? createOutputUrl(job.result?.outputs[0]) : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const input = file ? { image_base64: await readImage(file) } : { asset_id: source?.asset_id };
      const created = await requestJson<CreateJobResponse>("/generate/image/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...input,
          prompt: instruction.trim(),
          model_id: modelId,
          project_id: file ? projectId : source?.project_id ?? null,
        }),
      });
      setJob(null);
      setReconnecting(false);
      rememberJob(created.job_id);
      setJobId(created.job_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("編集を開始できませんでした。"));
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }

  async function cancel() {
    if (!jobId || !tracking) return;
    setError(null);
    try {
      const result = await requestJson<JobResponse>(`/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: "POST",
      });
      setJob(result);
      // Refetch the recorded status, including after a cancellation race.
      setPollRevision((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("編集を中止できませんでした。"));
    }
  }

  return (
    <details className="section-card image-edit-panel" open={jobId ? true : undefined}>
      <summary>{t("画像と文章で編集")}</summary>
      <p className="section-footnote">
        {t("元画像を残したまま、文章で指定した別テイクをローカルで作ります。")}
      </p>
      <form onSubmit={(event) => { void submit(event); }}>
        <label className="field">
          <span>{t("端末の画像を選ぶ（任意）")}</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={submitting || tracking}
            onChange={(event) => {
              const selected = event.currentTarget.files?.[0] ?? null;
              setError(null);
              if (selected && (selected.size > MAX_FILE_BYTES ||
                (selected.type && !["image/png", "image/jpeg", "image/webp"].includes(selected.type)))) {
                setFile(null);
                event.currentTarget.value = "";
                setError(t("5 MiB以下のPNG、JPEG、WebPを選んでください。"));
              } else {
                setFile(selected);
              }
            }} />
        </label>
        <p className="section-footnote">
          {file ? t("端末の画像：{name}", { name: file.name })
            : source ? t("ライブラリで選択中の画像を使います。")
              : t("ライブラリで画像を選ぶか、端末の画像を指定してください。")}
        </p>
        <label className="field">
          <span>{t("画像編集モデル")}</span>
          <select value={modelId} onChange={(event) => setSelectedModel(event.target.value)}
            disabled={!eligible.length || submitting || tracking}>
            {eligible.length ? eligible.map((option) =>
              <option key={option.id} value={option.id}>{option.displayName}</option>)
              : <option value="">{t("使える画像編集モデルがありません")}</option>}
          </select>
        </label>
        <label className="field">
          <span>{t("変えたい点")}</span>
          <textarea value={instruction} maxLength={2000} rows={3}
            onChange={(event) => setInstruction(event.target.value)}
            disabled={submitting || tracking} placeholder={t("例：背景を夕暮れに変える")} />
        </label>
        <button type="submit" className="primary-button" disabled={!canSubmit}>
          {submitting ? t("編集中…") : t("画像から別テイクを作る")}
        </button>
        {tracking && <button type="button" className="secondary-button" onClick={() => { void cancel(); }}>
          {t("画像編集を中止")}
        </button>}
      </form>
      {jobId && <p role="status">{job
        ? t("画像編集：{status}", { status: t(jobStatusLabel(job.status)) })
        : t("画像編集の状態を確認中…")}</p>}
      {reconnecting && <p role="alert">
        {t("編集の状態を読み込めませんでした。再生成せず状態を確認できます。")}{" "}
        <button type="button" className="secondary-button" onClick={() => setPollRevision((n) => n + 1)}>
          {t("編集の状態を再確認")}
        </button>
      </p>}
      {(error || job?.error_message) && <p role="alert">{error || job?.error_message}</p>}
      {output && <a href={output} download>{t("別テイクの画像を保存")}</a>}
    </details>
  );
}
