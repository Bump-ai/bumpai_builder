import type { SendBuilderMessageInput } from "@/types";
import type { BuilderConversationSnapshot } from "@/types";
import { websiteImportIdFromPrompt } from './website-import';

/** Metadata may arrive well before history; an empty provisional list proves nothing. */
export function canSubmitInitialBuilderRequest(projectId: string, snapshot: BuilderConversationSnapshot, input?: Pick<SendBuilderMessageInput, 'prompt'> | null): boolean {
  const approvedWebsiteBatch = Boolean(websiteImportIdFromPrompt(input?.prompt || ''));
  return snapshot.projectId === projectId && snapshot.historyLoaded === true &&
    !snapshot.activeRequestId && (approvedWebsiteBatch || snapshot.messages.length === 0 && !snapshot.hasSuccessfulBuild);
}

const DATABASE_NAME = "bumpai-builder";
const STORE_NAME = "initial-requests";
const DATABASE_VERSION = 1;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface StoredInitialRequest {
  projectId: string;
  input: SendBuilderMessageInput;
  createdAt: number;
}

const memoryFallback = new Map<string, StoredInitialRequest>();

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !window.indexedDB) {
    return Promise.resolve(null);
  }

  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "projectId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveInitialBuilderRequest(
  projectId: string,
  input: SendBuilderMessageInput,
): Promise<void> {
  const record: StoredInitialRequest = {
    projectId,
    input,
    createdAt: Date.now(),
  };
  memoryFallback.set(projectId, record);

  try {
    const database = await openDatabase();
    if (!database) return;

    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    }).finally(() => database.close());
  } catch {
    // The in-memory copy still carries the request through client navigation.
  }
}

export async function getInitialBuilderRequest(
  projectId: string,
): Promise<SendBuilderMessageInput | null> {
  const memoryRecord = memoryFallback.get(projectId);
  if (memoryRecord && Date.now() - memoryRecord.createdAt <= MAX_AGE_MS) {
    return memoryRecord.input;
  }

  const database = await openDatabase();
  if (!database) return null;

  const record = await new Promise<StoredInitialRequest | undefined>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(projectId);
    request.onsuccess = () => resolve(request.result as StoredInitialRequest | undefined);
    request.onerror = () => reject(request.error);
  }).finally(() => database.close());

  if (!record) return null;
  if (Date.now() - record.createdAt > MAX_AGE_MS) {
    await clearInitialBuilderRequest(projectId);
    return null;
  }

  memoryFallback.set(projectId, record);
  return record.input;
}

export async function clearInitialBuilderRequest(projectId: string): Promise<void> {
  memoryFallback.delete(projectId);
  const database = await openDatabase();
  if (!database) return;

  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(projectId);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  }).finally(() => database.close());
}
