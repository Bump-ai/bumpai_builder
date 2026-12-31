/** The model puts this heading on its own line in the final reply. */
export function readRunReplyTitle(reply: string) {
  const match = /^\*\*([^\r\n*]{3,76})\*\*(?:\r?\n|$)/.exec(reply.trim());
  if (!match) return;
  const title = match[1].trim();
  if (!title || title.length < 3 || /[<>`\u0000-\u001f]/.test(title) || /https?:\/\//i.test(title)) return;
  return { title, body: reply.trim().slice(match[0].length).trimStart() };
}
