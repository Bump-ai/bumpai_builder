export function projectExportFilenameFromDisposition(disposition: string | null, fallback: string): string {
  const match = disposition?.match(/filename="([a-zA-Z0-9._-]+)"/i);
  const filename = match?.[1] || fallback;
  return filename.toLowerCase().endsWith(".zip") ? filename : fallback;
}
