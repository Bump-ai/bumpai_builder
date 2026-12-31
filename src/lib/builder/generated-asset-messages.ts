import type { ChatMessage, GeneratedAsset, GeneratedAssetBatch } from "../../types/builder";

const isBuildGallery = (message: ChatMessage) => message.kind === "generated-assets" && (
  message.generatedAssetBatch?.origin === "build" || message.generatedAssets?.some(asset => asset.origin === "build")
);

/** Keep per-tool batches for event updates, but present one stable card per build. */
export function groupBuildAssetMessages(messages: ChatMessage[], activeRequestId?: string | null): ChatMessage[] {
  const result: ChatMessage[] = [];
  const groups = new Map<string, ChatMessage[]>();
  for (const message of messages) {
    if (!isBuildGallery(message)) {
      result.push(message);
      continue;
    }
    const key = message.requestId || message.id;
    const group = groups.get(key);
    if (group) group.push(message);
    else {
      groups.set(key, [message]);
      result.push(message);
    }
  }
  return result.map(message => {
    if (!isBuildGallery(message)) return message;
    const group = groups.get(message.requestId || message.id)!;
    const assets = [...new Map(group.flatMap(item => item.generatedAssets || []).map(asset => [asset.id, asset])).values()];
    const batches = group.flatMap(item => item.generatedAssetBatch ? [item.generatedAssetBatch] : []);
    const active = Boolean(activeRequestId && message.requestId === activeRequestId);
    const unfinished = batches.some(batch => batch.status === "generating" || batch.status === "queued");
    const failed = batches.some(batch => batch.status === "failed");
    const status: GeneratedAssetBatch["status"] = unfinished
      ? active ? "generating" : "cancelled"
      : batches.some(batch => batch.status === "cancelled") ? "cancelled"
      : failed ? "failed" : "completed";
    return {
      ...message,
      id: `build-images-${message.requestId || message.id}`,
      generatedAssets: assets,
      generatedAssetBatch: {
        id: `build-images-${message.requestId || message.id}`,
        origin: "build",
        status,
        total: batches.reduce((total, batch) => total + batch.total, 0),
        completed: assets.filter(asset => asset.status === "ready").length,
        ...(failed ? { error: "Some images could not be generated." } : {}),
      },
    };
  });
}

/** Restore image jobs beside the conversation where they were generated. */
export function restoreBuildAssetMessages(messages: ChatMessage[], assets: GeneratedAsset[]): ChatMessage[] {
  const firstAssetAtByRequest = new Map<string, number>();
  const batches = new Map<string, GeneratedAsset[]>();
  for (const asset of assets) {
    if (asset.origin !== "build") continue;
    if (asset.requestId) {
      const createdAt = Date.parse(asset.createdAt);
      const previousAt = firstAssetAtByRequest.get(asset.requestId);
      if (Number.isFinite(createdAt) && (previousAt === undefined || createdAt < previousAt)) {
        firstAssetAtByRequest.set(asset.requestId, createdAt);
      }
    }
    const batch = batches.get(asset.batchId) || [];
    batch.push(asset);
    batches.set(asset.batchId, batch);
  }

  const result = messages.flatMap(message => {
    if (message.kind !== "edits" || !message.requestId || !message.edits?.length) return [message];
    const firstAssetAt = firstAssetAtByRequest.get(message.requestId);
    if (firstAssetAt === undefined) return [message];
    const before: NonNullable<ChatMessage["edits"]> = [];
    const after: NonNullable<ChatMessage["edits"]> = [];
    for (const edit of message.edits) {
      const editAt = Date.parse(edit.timestamp || message.timestamp);
      (Number.isFinite(editAt) && editAt > firstAssetAt ? after : before).push(edit);
    }
    const timestampFor = (edits: typeof before) => edits
      .map(edit => Date.parse(edit.timestamp || message.timestamp))
      .filter(Number.isFinite)
      .sort((left, right) => left - right)[0];
    if (!before.length || !after.length) {
      const edits = before.length ? before : after;
      const editAt = timestampFor(edits);
      return [{
        ...message,
        id: after.length ? `${message.id}-after-images` : message.id,
        ...(editAt !== undefined ? { timestamp: new Date(editAt).toISOString() } : {}),
        edits,
      }];
    }
    const beforeAt = timestampFor(before);
    const afterAt = timestampFor(after);
    return [
      { ...message, id: `${message.id}-before-images`, ...(beforeAt !== undefined ? { timestamp: new Date(beforeAt).toISOString() } : {}), edits: before },
      { ...message, id: `${message.id}-after-images`, ...(afterAt !== undefined ? { timestamp: new Date(afterAt).toISOString() } : {}), edits: after },
    ];
  });
  for (const [batchId, batchAssets] of batches) {
    const first = batchAssets[0];
    const completed = batchAssets.filter(asset => asset.status === "ready").length;
    const generating = batchAssets.some(asset => asset.status === "queued" || asset.status === "generating");
    const failed = batchAssets.some(asset => asset.status === "failed");
    const message: ChatMessage = {
      id: `generated-assets-${batchId}`,
      sender: "ai",
      text: "",
      timestamp: first.createdAt,
      requestId: first.requestId,
      kind: "generated-assets",
      generatedAssets: batchAssets,
      generatedAssetBatch: {
        id: batchId, origin: "build", completed, total: first.total,
        status: generating ? "generating" : failed ? "failed" : "completed",
      },
    };
    const existing = result.findIndex(item => item.id === message.id);
    if (existing >= 0) result[existing] = message;
    else {
      const next = result.findIndex(item => Date.parse(item.timestamp) > Date.parse(message.timestamp));
      result.splice(next < 0 ? result.length : next, 0, message);
    }
  }
  return result;
}
