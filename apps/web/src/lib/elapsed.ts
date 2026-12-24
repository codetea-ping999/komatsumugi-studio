/** "0:07", "12:30" or "1:02:03" since an API timestamp; null if unreadable. */
export function formatElapsed(since: string, now: number): string | null {
  const start = new Date(since).valueOf();
  if (Number.isNaN(start)) {
    return null;
  }
  const total = Math.max(0, Math.floor((now - start) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}
