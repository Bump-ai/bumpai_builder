import { isLocalMode } from './config.js';
import { beginGenerationShutdown, isGenerationShutdownStarted, trackGeneration, waitForGenerations } from '../services/generationLifecycle.js';

export function isLocalShutdownStarted(): boolean {
  return isLocalMode() && isGenerationShutdownStarted();
}

export function beginLocalShutdown(controllers: Iterable<AbortController> = []): void {
  if (!isLocalMode()) return;
  beginGenerationShutdown(controllers);
}

/** Keep the entire generation finalizer, including billing, alive during reload. */
export function trackLocalGeneration<T>(task: Promise<T>): Promise<T> {
  if (!isLocalMode()) return task;
  return trackGeneration(task);
}

export async function waitForLocalGenerations(timeoutMs = 8000): Promise<boolean> {
  if (!isLocalMode()) return true;
  return waitForGenerations(timeoutMs);
}
