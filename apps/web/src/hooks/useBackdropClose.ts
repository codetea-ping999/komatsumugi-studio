import { useRef, type MouseEvent, type PointerEvent } from "react";

function isBackdrop(event: MouseEvent<HTMLDialogElement>): boolean {
  if (event.target !== event.currentTarget) return false;
  // The dialog's own padding also reports the dialog as the target.
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientX < box.left || event.clientX > box.right
    || event.clientY < box.top || event.clientY > box.bottom;
}

/**
 * Closes a modal `<dialog>` when the area around it is pressed. The press has to
 * start and end outside, so dragging a text selection out of a field does not
 * close it. Spread the result on the dialog.
 */
export function useBackdropClose(close: () => void) {
  const startedOutside = useRef(false);
  return {
    onPointerDown(event: PointerEvent<HTMLDialogElement>) {
      startedOutside.current = isBackdrop(event);
    },
    onClick(event: MouseEvent<HTMLDialogElement>) {
      if (startedOutside.current && isBackdrop(event)) close();
      startedOutside.current = false;
    },
  };
}
