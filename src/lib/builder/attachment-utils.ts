import type { ChatAttachment } from "@/types";

export function isImageAttachment(file: ChatAttachment): boolean {
  return (
    (file.type || file.mimeType || "").startsWith("image/") ||
    /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(file.name)
  );
}

/**
 * Returns the stable server/GCS identifier used by the old Builder's visible
 * [Attachment: ...] tokens. The wire payload separately carries the real pod path.
 */
export function attachmentReferenceFilename(file: ChatAttachment): string {
  if (file.filename) return file.filename;
  try {
    const urlName = decodeURIComponent(
      new URL(file.url, "http://localhost").pathname.split("/").pop() || "",
    );
    if (urlName) return urlName;
  } catch {
    // Fall through to historical pod paths/display names.
  }
  return file.path?.replaceAll("\\", "/").split("/").pop() || file.name;
}

export function attachmentLabel(file: ChatAttachment, index = 0): string {
  const label = file.label?.trim();
  if (label) return label;
  return isImageAttachment(file) ? `Image ${index + 1}` : file.name;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type AttachmentTextPart =
  | { type: "text"; value: string }
  | { type: "reference"; file: ChatAttachment; label: string };

function attachmentAliases(file: ChatAttachment, label: string): string[] {
  let urlName = "";
  try {
    urlName = decodeURIComponent(new URL(file.url, "http://localhost").pathname.split("/").pop() || "");
  } catch {
    // Keep the aliases available even for malformed historical URLs.
  }
  const pathName = file.path?.replaceAll("\\", "/").split("/").pop() || "";
  return [
    ...new Set(
      [label, file.name, file.filename, pathName, urlName, file.id].filter(
        (value): value is string => Boolean(value),
      ),
    ),
  ];
}

/**
 * Preserves the position of both full_app's optimistic @Image N tokens and the
 * Web-App database's persisted [Attachment: filename] tokens.
 */
export function attachmentTextParts(text: string, files: ChatAttachment[]): AttachmentTextPart[] {
  if (!text || files.length === 0) return text ? [{ type: "text", value: text }] : [];

  const aliases = new Map<string, { file: ChatAttachment; label: string }>();
  const images = files.filter(isImageAttachment);
  files.forEach((file) => {
    const imageIndex = images.findIndex((image) => image.id === file.id);
    const label = attachmentLabel(file, imageIndex >= 0 ? imageIndex : 0);
    attachmentAliases(file, label).forEach((alias) => {
      aliases.set(alias.toLocaleLowerCase(), { file, label });
    });
  });

  const aliasPattern = [...aliases.keys()]
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
    .join("|");
  if (!aliasPattern) return [{ type: "text", value: text }];

  const tokenPattern = new RegExp(
    `\\[Attachment:\\s*(${aliasPattern})\\s*\\]|@(${aliasPattern})(?=\\s|$|[.,;:!?])`,
    "gi",
  );
  const parts: AttachmentTextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ type: "text", value: text.slice(cursor, index) });
    const alias = (match[1] || match[2] || "").trim().toLocaleLowerCase();
    const reference = aliases.get(alias);
    if (reference) parts.push({ type: "reference", ...reference });
    else parts.push({ type: "text", value: match[0] });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) parts.push({ type: "text", value: text.slice(cursor) });
  return parts;
}

/** Removes legacy inline @filename pills when reference chips are rendered. */
export function stripAttachmentMentions(text: string, files: ChatAttachment[]): string {
  const references = files.filter((file) => file.isReference);
  if (!references.length) return text;

  const aliases = references
    .flatMap((file, index) => [attachmentLabel(file, index), file.name])
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!aliases.length) return text;

  const pattern = new RegExp(`@(?:${aliases.map(escapeRegExp).join("|")})(?=\\s|$|[.,;:!?])`, "gi");
  return text
    .replace(pattern, "")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[ \t]+|[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
