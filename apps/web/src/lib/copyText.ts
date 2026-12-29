/**
 * Copies text and says whether it worked. Browsers offer the clipboard API only
 * on https and localhost, so a Studio opened from a phone over plain http needs
 * the older way. `near` keeps the helper field inside an open modal dialog,
 * because nothing outside it can take the selection.
 */
export async function copyText(text: string, near: HTMLElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const focused = document.activeElement;
    const field = document.createElement("textarea");
    field.value = text;
    field.readOnly = true;
    field.style.position = "fixed";
    field.style.opacity = "0";
    near.append(field);
    try {
      field.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
      if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    }
  }
}
