import type { BackendConnectionInfo, BackendEndpointSource, BackendUrlProblem } from "../runtime";
import type { Locale } from "../i18n";

/** Display only: keep an empty browser request base relative to the page. */
export function formatBackendEndpoint(info: BackendConnectionInfo): string {
  return !info.canEdit && info.endpoint === "" && typeof window !== "undefined"
    ? window.location.origin
    : info.endpoint;
}

/** Japanese source strings (i18n keys) naming where the endpoint came from. */
export const endpointSourceLabels: Record<BackendEndpointSource, string> = {
  "env-url": "環境変数 STUDIO_BACKEND_URL",
  saved: "このアプリで保存した接続先",
  dotenv: ".env の API_PORT",
  "env-port": "環境変数 API_PORT",
  "build-env": "ビルド時の VITE_API_BASE_URL",
  default: "既定値",
};

/** Japanese source strings (i18n keys) for a rejected backend URL. */
export const backendUrlProblemMessages: Record<BackendUrlProblem, string> = {
  empty: "接続先の URL を入力してください。",
  "invalid-url": "URL として読み取れません。例: http://127.0.0.1:8000",
  "unsupported-scheme": "http:// か https:// で始まる URL を入力してください。",
  "missing-host": "ホスト名を入力してください。",
  "credentials-not-allowed": "URL にユーザー名やパスワードは含められません。",
  "path-not-allowed": "パスや ? # を付けず、http://ホスト:ポート の形で入力してください。",
};

export function isBackendUrlProblem(value: unknown): value is BackendUrlProblem {
  return typeof value === "string" && value in backendUrlProblemMessages;
}

/** Wall-clock time of the last health check, in the UI language. */
export function formatCheckedAt(date: Date, locale: Locale): string {
  return date.toLocaleTimeString(locale === "en" ? "en-US" : "ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
