/**
 * Documentation surfaces (docs/pages/web-app/docs-*.md). Articles, FAQs, and
 * video tutorials are CMS/backend-owned and render their documented empty
 * states locally — no article/FAQ/video content is fabricated.
 */
export interface DocArticle {
  slug: string;
  title: string;
  excerpt: string;
  category: string;
  /** Sanitized HTML body (rendered via DOMPurify). */
  content: string;
}

export interface DocFaq {
  id: string;
  question: string;
  answer: string;
  category: string;
}

export interface VideoTutorial {
  id: string;
  title: string;
  description: string | null;
  category: string;
  duration: string;
  videoUrl: string;
}

export interface FaqSubmissionInput {
  question: string;
  category: string;
}
