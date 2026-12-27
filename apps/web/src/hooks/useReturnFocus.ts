import { useEffect } from "react";

/**
 * Gives focus back to whatever opened a dialog. A native `<dialog>` does this
 * itself only when it is closed while still in the page, not when React removes
 * it. Call before the effect that opens the dialog.
 */
export function useReturnFocus(): void {
  useEffect(() => {
    const opener = document.activeElement;
    return () => {
      // After React has finished removing the dialog.
      queueMicrotask(() => {
        if (opener instanceof HTMLElement && opener.isConnected) {
          opener.focus({ preventScroll: true });
        }
      });
    };
  }, []);
}
