import type { NewPreviewComment, PreviewComment, PreviewCommentMessage, PreviewCommentUpdate, PreviewTextDraft } from "@/lib/builder/preview-interactions";
import { apiClient, publicApiClient } from "./client";

export function savePreviewText(projectId: string, drafts: PreviewTextDraft[]) {
  return apiClient.post<{ applied: { index: number; path: string }[]; durable: boolean; error?: string }>(
    "/api/projects/" + encodeURIComponent(projectId) + "/files/save", {
      visualEdits: drafts.map(({ before, after, element: { tag, files } }) => ({ before, after, tag, files })),
    });
}

export function previewCommentsApi(projectId: string, mock: boolean, actorId: string) {
  const path = "/api/projects/" + encodeURIComponent(projectId) + "/preview-comments";
  const storage = "bump:preview-comments:" + projectId;
  const read = (): PreviewComment[] => {
    try { return JSON.parse(window.localStorage.getItem(storage) || "[]"); } catch { return []; }
  };
  const write = (comments: PreviewComment[]) => window.localStorage.setItem(storage, JSON.stringify(comments));
  const change = (id: string, update: (comment: PreviewComment) => PreviewComment) => {
    const comments = read();
    const index = comments.findIndex(comment => comment.id === id);
    if (index < 0) throw new Error("Comment not found.");
    comments[index] = { ...update(comments[index]), updatedAt: new Date().toISOString() };
    write(comments);
    return comments[index];
  };
  function editMessage(message: PreviewCommentMessage, input: PreviewCommentUpdate): PreviewCommentMessage {
    if (input.type === "edit") return { ...message, text: input.text, editedAt: new Date().toISOString() };
    if (input.type === "delete") return { ...message, text: "[Deleted]", deleted: true, reactions: [] };
    const reactions = (message.reactions ?? []).filter(item => item.emoji !== input.emoji || item.authorId !== actorId);
    if (input.active) reactions.push({ emoji: input.emoji, authorId: actorId });
    return { ...message, reactions };
  }
  if (mock) return {
    list: async () => read(),
    get: async (id: string) => read().find(comment => comment.id === id) ?? null,
    add: async (input: NewPreviewComment) => {
      const comment = { ...input, authorId: actorId, createdAt: new Date().toISOString(), resolved: false, replies: [] };
      write([comment, ...read().filter(item => item.id !== input.id)].slice(0, 100));
      return comment;
    },
    reply: async (id: string, replyId: string, text: string) => change(id, comment => ({
      ...comment, replies: [...comment.replies, { id: replyId, text, authorId: actorId, createdAt: new Date().toISOString() }],
    })),
    resolve: async (id: string, resolved: boolean) => change(id, comment => ({ ...comment, resolved })),
    updateMessage: async (id: string, messageId: string, input: PreviewCommentUpdate) => change(id, comment =>
      id === messageId ? { ...comment, ...editMessage(comment, input), image: input.type === "delete" ? undefined : comment.image } :
        { ...comment, replies: comment.replies.map(message => message.id === messageId ? editMessage(message, input) : message) }),
  };
  return {
    list: async () => (await apiClient.get<{ comments: PreviewComment[] }>(path)).comments,
    get: async (id: string) => (await apiClient.get<{ comment: PreviewComment }>(path + "/" + id)).comment,
    add: async (input: NewPreviewComment) => (await apiClient.post<{ comment: PreviewComment }>(path, input)).comment,
    reply: async (id: string, replyId: string, text: string, mentions?: string[]) => (await apiClient.post<{ comment: PreviewComment }>(path + "/" + id + "/replies", { id: replyId, text, mentions })).comment,
    resolve: async (id: string, resolved: boolean) => (await apiClient.patch<{ comment: PreviewComment }>(path + "/" + id, { resolved })).comment,
    updateMessage: async (id: string, messageId: string, input: PreviewCommentUpdate) =>
      (await apiClient.patch<{ comment: PreviewComment }>(path + "/" + id + "/messages/" + messageId, input)).comment,
  };
}

export type PreviewCommentsApi = ReturnType<typeof previewCommentsApi>;

export type SharedPreviewSession = {
  projectId: string; title: string; viewerId: string; allowComments: boolean; previewUrl: string;
};

export function sharedPreviewApi(token: string, guest: string) {
  const path = "/api/preview-share";
  const options = { cache: "no-store", referrerPolicy: "no-referrer", headers: { Authorization: "Preview " + token, "X-Preview-Guest": guest } } as const;
  const thread = (id: string) => path + "/comments/" + encodeURIComponent(id);
  return {
    session: () => publicApiClient.get<SharedPreviewSession>(path + "/session", options),
    list: async () => (await publicApiClient.get<{ comments: PreviewComment[] }>(path + "/comments", options)).comments,
    get: async (id: string) => (await publicApiClient.get<{ comment: PreviewComment }>(thread(id), options)).comment,
    add: async (input: NewPreviewComment) => (await publicApiClient.post<{ comment: PreviewComment }>(path + "/comments", input, options)).comment,
    reply: async (id: string, replyId: string, text: string) => (await publicApiClient.post<{ comment: PreviewComment }>(thread(id) + "/replies", { id: replyId, text }, options)).comment,
    updateMessage: async (id: string, messageId: string, input: PreviewCommentUpdate) =>
      (await publicApiClient.patch<{ comment: PreviewComment }>(thread(id) + "/messages/" + encodeURIComponent(messageId), input, options)).comment,
    resolve: async (): Promise<PreviewComment> => { throw new Error("Guests cannot resolve threads."); },
  };
}

