import { useState } from "react";
import { useT } from "../i18n";
import { friendlyError } from "../lib/friendlyError";
import { needsSoftwareNotFiles } from "../lib/modelCards";
import { formatGiB, type ModelDownloadJob } from "../lib/modelDownloads";
import type {
  LocalModelInstallOptions,
  LocalModelInstallOutcome,
  LocalModelInstallPhase,
  ModelInstallGuide,
  ModelOption,
} from "./promptFormTypes";

/** The download controls a card needs; absent when the API cannot download. */
export type ModelInstallCardDownload = {
  job: ModelDownloadJob | null;
  startError: { message: string; code: string | null } | null;
  /** Another model is downloading: the API runs one download at a time. */
  otherBusy: boolean;
  start: (licenseName: string, replace?: boolean) => void;
  cancel: (jobId: string) => void;
  dismiss: () => void;
};

type ModelInstallCardProps = {
  model: ModelOption;
  guide: ModelInstallGuide | null;
  /** Marks the one model to start with when none is installed. */
  recommended?: boolean;
  onInstallLocalModel?: (
    modelId: string,
    options?: LocalModelInstallOptions,
    onPhase?: (phase: LocalModelInstallPhase) => void,
  ) => Promise<LocalModelInstallOutcome>;
  download?: ModelInstallCardDownload;
  /** Shown once a download has made the model usable. */
  onUse?: () => void;
};

type InstallState =
  | { kind: "idle" }
  | { kind: "picking" }
  | { kind: "installing" }
  | { kind: "done"; message: string }
  | { kind: "failed"; message: string }
  | { kind: "confirm"; message: string; sourcePath: string };

const downloadPhaseText = {
  preparing: "配布元を確認しています…",
  downloading: "ダウンロードしています…",
  placing: "ファイルを確認して配置しています…",
} as const;

/**
 * One missing model on the Setup screen. When the API knows a pinned source,
 * the main action is a licence-gated download; placing a folder the user
 * already has stays available as the second way.
 */
export function ModelInstallCard({
  model,
  guide,
  onInstallLocalModel,
  recommended = false,
  download,
  onUse,
}: ModelInstallCardProps) {
  const t = useT();
  const [state, setState] = useState<InstallState>({ kind: "idle" });
  const [consentOpen, setConsentOpen] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const softwareOnly = needsSoftwareNotFiles(model);
  const offer = download && !softwareOnly ? (model.download ?? null) : null;
  const job = download?.job ?? null;
  const downloading = job !== null && (job.status === "preparing" || job.status === "downloading" || job.status === "placing");
  const canInstall = Boolean(onInstallLocalModel) && model.supportsLocalInstall && !softwareOnly;
  const isPlacing = state.kind === "picking" || state.kind === "installing";
  const isWorking = isPlacing || downloading;

  async function run(options?: LocalModelInstallOptions): Promise<void> {
    if (!onInstallLocalModel) {
      return;
    }
    // A known folder (replace after confirming) skips the folder dialog.
    setState({ kind: options?.sourcePath ? "installing" : "picking" });
    const outcome = await onInstallLocalModel(model.id, options, (phase) => {
      setState({ kind: phase });
    });
    if (outcome.status === "cancelled") {
      setState({ kind: "idle" });
    } else if (outcome.status === "installed") {
      setState({ kind: "done", message: outcome.message });
    } else if (outcome.status === "needs_replace") {
      setState({ kind: "confirm", message: outcome.message, sourcePath: outcome.sourcePath });
    } else {
      setState({ kind: "failed", message: outcome.message });
    }
  }

  function startDownload(replace = false): void {
    if (!offer || !download) {
      return;
    }
    setConsentOpen(false);
    setAgreed(false);
    setState({ kind: "idle" });
    download.start(offer.licenseName, replace);
  }

  const percent =
    job && job.totalBytes > 0
      ? Math.min(100, Math.floor((job.downloadedBytes / job.totalBytes) * 100))
      : 0;
  const needsReplace =
    job?.errorCode === "destination_not_empty" ||
    download?.startError?.code === "destination_not_empty";

  const failure = download?.startError?.message ?? (job?.status === "failed" ? job.message : null);
  const failureCode = download?.startError?.code ?? job?.errorCode ?? null;
  const signIn = offer?.requiresLogin ? (
    <ol className="setup-consent__login">
      <li>
        <a href={offer.pageUrl} target="_blank" rel="noreferrer">
          {t("配布元のページ")}
        </a>
        {t("で利用条件に同意する")}
      </li>
      <li>
        {t("ターミナルで次を実行してサインインする")}: <code>{offer.loginCommand ?? "hf auth login"}</code>
      </li>
    </ol>
  ) : null;

  return (
    <li className="setup-install" aria-busy={isWorking}>
      <div className="setup-install__row">
        <div>
          <strong>{model.displayName}</strong>
          {recommended ? (
            <p className="setup-install__recommended">
              <strong>{t("まずはこれ")}</strong> {t("迷ったらこのモデルから。ログインなしでダウンロードできます。")}
            </p>
          ) : null}
          {offer ? (
            <p className="setup-install__facts">
              <span>{offer.repoId}</span>
              <span>{t("約 {size} GiB", { size: formatGiB(offer.approxSizeBytes) })}</span>
              <span
                className={`setup-install__license setup-install__license--${offer.commercialUse ? "commercial" : "noncommercial"}`}
              >
                {offer.licenseName}
                {" · "}
                {offer.commercialUse ? t("商用利用可") : t("商用利用不可")}
              </span>
            </p>
          ) : null}
          {guide && !offer && !softwareOnly ? <p>{t(guide.note)}</p> : null}
          {model.runtimeStatus === "unsupported_python" ? (
            <p>
              {t("今のスタジオの Python では動きません。Python 3.12 でスタジオを入れ直すか、VOICEVOX を使ってください。")}
            </p>
          ) : null}
          {model.setupCommand && !model.isAvailable ? (
            <div className="setup-install__software">
              <p>
                {softwareOnly
                  ? t("モデルは配置済みです。あと、追加のソフトを入れると使えます。ターミナルで次を実行してから、スタジオを起動し直してください。")
                  : t("ファイルのほかに、追加のソフトも必要です。ターミナルで次を実行してから、スタジオを起動し直してください。")}
              </p>
              <code>{model.setupCommand}</code>
            </div>
          ) : null}
          {model.installPath ? (
            <p className="setup-missing__files">
              {t("配置先")}: <code>{model.installPath}</code>
            </p>
          ) : null}
          {model.isAvailable ? null : model.availabilityMessage ? (
            <details className="setup-missing__files">
              <summary>{t("使えない理由の詳細")}</summary>
              {model.availabilityMessage}
            </details>
          ) : (
            <p className="setup-missing__files">{t("必要なモデルファイルが見つかりません。")}</p>
          )}
        </div>
        <div className="setup-install__actions">
          {offer ? (
            <button
              type="button"
              className="primary-button"
              disabled={isWorking || consentOpen || Boolean(download?.otherBusy)}
              onClick={() => setConsentOpen(true)}
            >
              {t("ダウンロード…")}
            </button>
          ) : guide && !softwareOnly ? (
            <a className="secondary-button" href={guide.url} target="_blank" rel="noreferrer">
              {t("取得先を開く")}
            </a>
          ) : null}
          {canInstall ? (
            <button
              type="button"
              className="secondary-button"
              disabled={isWorking}
              onClick={() => {
                void run();
              }}
            >
              {isPlacing ? t("配置中…") : t("手元のモデルを配置…")}
            </button>
          ) : null}
        </div>
      </div>

      {offer && download?.otherBusy && !downloading ? (
        <p className="setup-install__status">
          {t("ほかのモデルをダウンロード中です。終わってから押してください。")}
        </p>
      ) : null}

      {offer && consentOpen ? (
        <div className="setup-consent" role="group" aria-label={t("ダウンロードの確認")}>
          <p>
            {t("{repo} から約 {size} GiB をダウンロードして、配置先に置きます。", {
              repo: offer.repoId,
              size: formatGiB(offer.approxSizeBytes),
            })}
          </p>
          <ul>
            <li>
              {t("利用条件")}:{" "}
              <a href={offer.licenseUrl} target="_blank" rel="noreferrer">
                {offer.licenseName}
              </a>
            </li>
            <li>
              {t("配布元")}:{" "}
              <a href={offer.pageUrl} target="_blank" rel="noreferrer">
                {offer.pageUrl}
              </a>
            </li>
          </ul>
          {!offer.commercialUse ? (
            <p className="setup-consent__warning">
              {t("このモデルの利用条件は商用利用を認めていません。作ったものを販売や仕事に使わないでください。")}
            </p>
          ) : null}
          {offer.requiresLogin ? (
            <div className="setup-consent__warning">
              <p>{t("このモデルは、先に次の 2 つを済ませないとダウンロードできません。")}</p>
              {signIn}
            </div>
          ) : null}
          <label className="setup-consent__agree">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(event) => setAgreed(event.target.checked)}
            />
            {t("利用条件を読み、同意します")}
          </label>
          <div className="setup-install__actions">
            <button
              type="button"
              className="primary-button"
              disabled={!agreed}
              onClick={() => startDownload()}
            >
              {t("同意してダウンロード")}
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setConsentOpen(false);
                setAgreed(false);
              }}
            >
              {t("やめる")}
            </button>
          </div>
        </div>
      ) : null}

      {job && downloading ? (
        <div className="setup-progress" role="status">
          <div className="setup-progress__label">
            <span>{t(downloadPhaseText[job.status as keyof typeof downloadPhaseText])}</span>
            {job.status === "downloading" ? (
              <span>
                {t("{done} / {total} GiB（{percent}%）", {
                  done: formatGiB(job.downloadedBytes),
                  total: formatGiB(job.totalBytes),
                  percent,
                })}
              </span>
            ) : null}
          </div>
          <progress
            max={100}
            value={job.status === "placing" ? 100 : percent}
            aria-label={t("{name} のダウンロード", { name: model.displayName })}
          />
          {job.status !== "placing" ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => download?.cancel(job.id)}
            >
              {t("ダウンロードを中止")}
            </button>
          ) : null}
        </div>
      ) : null}

      {job?.status === "done" ? (
        <p className="setup-install__status" role="status">
          ✓{" "}
          {job.isAvailable
            ? t("{name} をダウンロードして配置しました。使えるようになりました。", {
                name: model.displayName,
              })
            : t("{name} を配置しましたが、まだ使えません: {reason}", {
                name: model.displayName,
                reason: friendlyError(job.message, t),
              })}
          {job.restartRequired
            ? ` ${t("このモデルは使用中だったため、新しいファイルは API を再起動すると使われます。")}`
            : ""}
          {job.isAvailable && onUse ? (
            <button type="button" className="primary-button" onClick={onUse}>
              {t("このモデルで作る")}
            </button>
          ) : null}
        </p>
      ) : null}
      {job?.status === "cancelled" ? (
        <p className="setup-install__status" role="status">
          {t("ダウンロードを中止しました。途中のファイルは削除しました。")}
        </p>
      ) : null}
      {failure ? (
        <div className="setup-install__status setup-install__status--error" role="alert">
          <FailureText message={failure} />
          {failureCode === "login_required" ? signIn : null}
          {needsReplace && offer ? (
            <div className="setup-install__actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  download?.dismiss();
                  startDownload(true);
                }}
              >
                {t("置き換えてダウンロード")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {state.kind === "picking" ? (
        <p className="setup-install__status" role="status">
          {t(
            "フォルダ選択の画面で、モデルのフォルダを選んでください。見当たらない場合は、ほかのウィンドウの後ろや Dock を確認してください。",
          )}
        </p>
      ) : null}
      {state.kind === "installing" ? (
        <p className="setup-install__status" role="status">
          {t("コピーして確認しています。モデルが大きいと数分かかります。")}
        </p>
      ) : null}
      {state.kind === "done" ? (
        <p className="setup-install__status" role="status">
          ✓ {state.message}
        </p>
      ) : null}
      {state.kind === "failed" ? (
        <div className="setup-install__status setup-install__status--error" role="alert">
          <FailureText message={state.message} />
        </div>
      ) : null}
      {state.kind === "confirm" ? (
        <div className="setup-install__status" role="alert">
          <p>{state.message}</p>
          <div className="setup-install__actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                void run({ sourcePath: state.sourcePath, replace: true });
              }}
            >
              {t("置き換えて配置")}
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setState({ kind: "idle" })}
            >
              {t("キャンセル")}
            </button>
          </div>
        </div>
      ) : null}
      {canInstall && !offer ? (
        <p className="setup-install__trust">
          {t("信頼できる配布元から入手したモデルだけを配置してください。")}
        </p>
      ) : null}
    </li>
  );
}

/** What went wrong in plain words, with the API's own message one click away. */
function FailureText({ message }: { message: string }) {
  const t = useT();
  const text = friendlyError(message, t);
  return (
    <>
      <p>⚠ {text}</p>
      {text !== message ? (
        <details>
          <summary>{t("元のエラー")}</summary>
          <code>{message}</code>
        </details>
      ) : null}
    </>
  );
}
