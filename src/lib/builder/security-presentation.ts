export function relativeScanTime(value: string, now = Date.now()) {
  const date = new Date(value).getTime();
  if (!Number.isFinite(date)) return "Unknown time";
  const seconds = Math.max(0, Math.floor((now - date) / 1000));
  if (seconds < 10) return "just now";
  for (const [unit, size] of [
    ["year", 31536000],
    ["month", 2592000],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
  ] as const)
    if (seconds >= size) {
      const n = Math.floor(seconds / size);
      return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
    }
  return "just now";
}
export function scanDuration(start: string, end: string | number) {
  const seconds = Math.max(
    0,
    Math.floor((new Date(end).getTime() - new Date(start).getTime()) / 1000),
  );
  if (!Number.isFinite(seconds)) return "Unknown duration";
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${seconds % 60 ? ` ${seconds % 60}s` : ""}`;
}
