import { useEffect } from "react";
import { friendlyError } from "../lib/friendlyError";
import { useT } from "../i18n";

const MESSAGE_DURATION_MS = 10_000;

type StudioNoticesProps = {
  error: string | null;
  message: string | null;
  /** Undo or follow-up offered beside the message while it is shown. */
  action?: { label: string; onClick: () => void } | null;
  onDismissError: () => void;
  onDismissMessage: () => void;
};

/**
 * Outcome of the last action, pinned to the window: the buttons that cause
 * these messages can be a full screen away from any fixed place in the page.
 * Errors stay until dismissed; confirmations leave by themselves.
 */
export function StudioNotices({
  error,
  message,
  action,
  onDismissError,
  onDismissMessage,
}: StudioNoticesProps) {
  const t = useT();

  useEffect(() => {
    if (!message) {
      return undefined;
    }
    const timer = window.setTimeout(onDismissMessage, MESSAGE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [message, onDismissMessage]);

  return (
    <div className="studio-notices">
      {error ? (
        <div className="studio-notice studio-notice--error" role="alert">
          <span>{friendlyError(error, t)}</span>
          <button
            type="button"
            className="studio-notice__close"
            onClick={onDismissError}
            aria-label={t("エラーを閉じる")}
          >
            ×
          </button>
        </div>
      ) : null}
      {/* Always mounted so screen readers announce text that arrives later. */}
      <div role="status">
        {message ? (
          <div className="studio-notice">
            <span>{message}</span>
            {action ? (
              <button type="button" className="secondary-button" onClick={action.onClick}>
                {action.label}
              </button>
            ) : null}
            <button
              type="button"
              className="studio-notice__close"
              onClick={onDismissMessage}
              aria-label={t("お知らせを閉じる")}
            >
              ×
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default StudioNotices;
