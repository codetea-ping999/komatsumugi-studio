import { useId, useState, type FormEvent } from "react";

import { useLocale, useT } from "../i18n";
import {
  backendUrlProblemMessages,
  endpointSourceLabels,
  formatBackendEndpoint,
  formatCheckedAt,
  isBackendUrlProblem,
} from "../lib/backendConnection";
import {
  isLoopbackUrl,
  normalizeBackendUrl,
  type BackendConnectionInfo,
} from "../runtime";
import { probeBackendHealth, saveBackendUrl } from "../studioClient";

type BackendConnectionPanelProps = {
  info: BackendConnectionInfo | null;
  apiReachable: boolean | null;
  lastCheckedAt: Date | null;
  isRetrying: boolean;
  onRetry: () => void;
  /** Called after a URL was saved or cleared, with the new connection. */
  onSaved: (info: BackendConnectionInfo) => void;
};

type PanelMessage = { kind: "success" | "error" | "info"; text: string };

/**
 * Where the Studio UI sends requests, whether that works right now, and — in
 * the desktop app — a place to change it. The desktop shell only connects; it
 * never starts the API, so the copy here never promises that it will.
 */
export function BackendConnectionPanel({
  info,
  apiReachable,
  lastCheckedAt,
  isRetrying,
  onRetry,
  onSaved,
}: BackendConnectionPanelProps) {
  const t = useT();
  const { locale } = useLocale();
  const inputId = useId();
  const hintId = useId();
  // `null` until the user types: the field then follows the current setting.
  const [typed, setTyped] = useState<string | null>(null);
  const draft = typed ?? info?.savedUrl ?? info?.endpoint ?? "";
  const [message, setMessage] = useState<PanelMessage | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | "clear" | null>(null);

  const status =
    apiReachable === null ? "checking" : apiReachable ? "online" : "offline";
  const statusText =
    status === "online" ? t("接続しています") : status === "offline" ? t("接続できません") : t("確認中");
  const statusMark = status === "online" ? "●" : status === "offline" ? "!" : "…";
  const normalized = normalizeBackendUrl(draft);
  const draftIsRemote = normalized.ok && !isLoopbackUrl(normalized.url);

  function problemText(problem: unknown): string {
    return isBackendUrlProblem(problem)
      ? t(backendUrlProblemMessages[problem])
      : t("保存できませんでした: {detail}", { detail: String(problem) });
  }

  async function handleTest(): Promise<void> {
    if (!normalized.ok) {
      setMessage({ kind: "error", text: problemText(normalized.problem) });
      return;
    }
    setBusy("test");
    setMessage({ kind: "info", text: t("{url} に接続しています…", { url: normalized.url }) });
    const result = await probeBackendHealth(normalized.url);
    setBusy(null);
    setMessage(
      result.ok
        ? { kind: "success", text: t("{url} の API に接続できました。", { url: normalized.url }) }
        : {
            kind: "error",
            text:
              result.reason === "timeout"
                ? t("{url} から応答がありません（5 秒）。API が起動しているか確認してください。", { url: normalized.url })
                : result.reason === "unexpected"
                  ? t("{url} は応答しましたが、Studio の API ではないようです。", { url: normalized.url })
                  : t("{url} に接続できません。API が起動しているか、URL とポートが正しいかを確認してください。", { url: normalized.url }),
          },
    );
  }

  async function persist(url: string | null): Promise<void> {
    setBusy(url === null ? "clear" : "save");
    try {
      const next = await saveBackendUrl(url);
      setTyped(null);
      setMessage({
        kind: "success",
        text:
          url === null
            ? t("保存した接続先を消しました。いまの接続先は {url} です。", { url: next.endpoint })
            : t("保存しました。これからの通信は {url} に送ります。", { url: next.endpoint }),
      });
      onSaved(next);
    } catch (error) {
      const detail = error instanceof Error ? error.message : error;
      setMessage({ kind: "error", text: problemText(detail) });
    } finally {
      setBusy(null);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!normalized.ok) {
      setMessage({ kind: "error", text: problemText(normalized.problem) });
      return;
    }
    void persist(normalized.url);
  }

  return (
    <section
      className="section-card connection-panel"
      id="setup-connection"
      aria-labelledby="setup-connection-heading"
    >
      <div className="section-card__header">
        <div>
          <p className="eyebrow">{t("接続")}</p>
          <h2 id="setup-connection-heading">{t("API への接続")}</h2>
        </div>
        <button type="button" className="secondary-button" onClick={onRetry} disabled={isRetrying}>
          {isRetrying ? t("確認中...") : t("再試行")}
        </button>
      </div>

      <p className={`connection-status connection-status--${status}`} role="status" aria-live="polite">
        <span aria-hidden="true">{statusMark}</span> <strong>{statusText}</strong>
        {lastCheckedAt ? (
          <span className="connection-status__time">
            {t("最終確認 {time}", { time: formatCheckedAt(lastCheckedAt, locale) })}
          </span>
        ) : null}
      </p>

      <dl className="connection-facts">
        <div>
          <dt>{t("接続先")}</dt>
          <dd>
            <code>{info ? formatBackendEndpoint(info) : "—"}</code>
          </dd>
        </div>
        <div>
          <dt>{t("決まり方")}</dt>
          <dd>{info ? t(endpointSourceLabels[info.source]) : "—"}</dd>
        </div>
      </dl>

      {info?.canEdit ? (
        <>
          {info.source === "env-url" ? (
            <p className="connection-note is-warning">
              {t("環境変数 STUDIO_BACKEND_URL が設定されているため、ここで保存した接続先は使われません。")}
            </p>
          ) : null}
          <form className="connection-form" onSubmit={handleSubmit} noValidate>
            <label className="field-group field-group--full" htmlFor={inputId}>
              <span>{t("接続先の URL")}</span>
              <input
                id={inputId}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={draft}
                placeholder="http://127.0.0.1:8000"
                aria-describedby={hintId}
                aria-invalid={typed !== null && !normalized.ok ? true : undefined}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setMessage(null);
                }}
                disabled={busy !== null}
              />
            </label>
            <p id={hintId} className="section-footnote">
              {t("例: http://127.0.0.1:8000。ポートだけ変えるときは http://127.0.0.1:8123 のように入力します。")}
              {info.settingsPath ? (
                <>
                  {" "}
                  {t("保存先: {path}", { path: info.settingsPath })}
                </>
              ) : null}
            </p>
            {draftIsRemote ? (
              <p className="connection-note is-warning">
                {t("この端末の外にある API です。その API が外部からの接続を受け付け、このアプリからのアクセス（CORS）を許可している必要があります。http は暗号化されないので、信頼できるネットワークか https を使ってください。端末トークン認証にはまだ対応していません。")}
              </p>
            ) : null}
            <div className="connection-form__actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  void handleTest();
                }}
                disabled={busy !== null}
              >
                {busy === "test" ? t("確認中...") : t("接続テスト")}
              </button>
              <button type="submit" className="primary-button" disabled={busy !== null}>
                {busy === "save" ? t("保存中...") : t("保存して接続")}
              </button>
              {info.savedUrl ? (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    void persist(null);
                  }}
                  disabled={busy !== null}
                >
                  {t("保存した接続先を消す")}
                </button>
              ) : null}
            </div>
          </form>
          {message ? (
            <p
              className={`connection-note is-${message.kind}`}
              role={message.kind === "error" ? "alert" : "status"}
            >
              {message.text}
            </p>
          ) : null}
          <details className="project-disclosure">
            <summary>{t("API の起動方法")}</summary>
            <p className="section-footnote">
              {t("このアプリが API を自動で起動できるのは、Studio フォルダの場所が分かるときだけです（アプリ設定フォルダの .env に CREATIVE_AI_STUDIO_ROOT=Studio フォルダのパス を書きます）。手動で起動するときは、Mac・Linux では Studio フォルダで ./scripts/run_api_dev.sh を、Windows ではスタートメニューの「Creative AI Studio Backend」を実行し、起動を待ってから「再試行」を押してください。接続できると自動で画面が使えるようになります。")}
            </p>
          </details>
        </>
      ) : (
        <p className="section-footnote">
          {t("ブラウザ版の接続先はビルド時の VITE_API_BASE_URL で決まります。API は ./scripts/start_studio.sh で Web UI と一緒に起動できます。")}
        </p>
      )}
    </section>
  );
}
