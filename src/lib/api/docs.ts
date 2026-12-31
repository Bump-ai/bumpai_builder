import type { DocArticle, DocFaq, FaqSubmissionInput, VideoTutorial } from "@/types";
import { ApiError, apiClient, isApiEnabled, publicApiClient, withFallback } from "./client";

/**
 * Documentation content (docs/pages/web-app/docs-*.md). Articles, FAQs, and
 * videos are CMS/backend-owned and resolve empty locally. Nothing is
 * fabricated. FAQ submission is gated and honest without a backend.
 */

export function listDocArticles(): Promise<DocArticle[]> {
  return withFallback(() => publicApiClient.get<DocArticle[]>("/api/docs/articles"), []);
}

export async function getDocArticle(slug: string): Promise<DocArticle | null> {
  try {
    return await withFallback(() => publicApiClient.get<DocArticle>(`/api/docs/articles/${encodeURIComponent(slug)}`), null);
  } catch (error) {
    // Legacy articles unavailable to anonymous readers are not public pages.
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

export function listDocFaqs(): Promise<DocFaq[]> {
  return withFallback(() => publicApiClient.get<DocFaq[]>("/api/docs/faqs"), []);
}

export function listVideoTutorials(): Promise<VideoTutorial[]> {
  return withFallback(() => publicApiClient.get<VideoTutorial[]>("/api/docs/videos"), []);
}

/** Submit an FAQ question. Returns false when no backend is connected. */
export async function submitFaqQuestion(input: FaqSubmissionInput): Promise<boolean> {
  if (!isApiEnabled()) return false;
  await apiClient.post("/api/docs/faq-submissions", input);
  return true;
}
