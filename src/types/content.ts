/**
 * Code-owned public content for the unified Web-App. These types no longer map
 * to the retired Website CMS collections.
 */

export interface HeroContent {
  titleLine1: string;
  titleLine2: string;
  subtitle: string;
  tagline: string;
}

/** A capability / benefit card: documented icon key + title (description optional). */
export interface FeatureCard {
  icon: string;
  title: string;
  description?: string;
}

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export type RoadmapStatus = "planned" | "in-progress" | "completed";

export interface RoadmapItem {
  id: string;
  month: string;
  status: RoadmapStatus;
  title: string;
  description: string;
  upvotes: number;
  downvotes: number;
}

export interface PricingPlan {
  id: string;
  name: string;
  monthlyPrice: number;
  yearlyPrice: number;
  monthlyCredits?: number;
  yearlyCredits?: number;
  monthlyIntegrationCredits?: number;
  yearlyIntegrationCredits?: number;
  description?: string;
  popular?: boolean;
  buttonText?: string;
}

export interface BlogPost {
  id: string;
  slug: string;
  title: string;
  excerpt?: string;
  /** Markdown article body (docs/pages/website/blog-post.md). */
  content?: string;
  author?: string;
  tags: string[];
  featured?: boolean;
  featuredImage?: string | null;
  readTime?: number | null;
  publishedDate?: string | null;
}

export interface ValueItem {
  icon: string;
  title: string;
  description: string;
}

export interface SocialLink {
  id: string;
  platform: string;
  url: string;
  icon: string;
}

export interface DemoVideo {
  id: string;
  title: string;
  videoId: string;
}

export interface HomeContent {
  hero: HeroContent;
  demoVideos: { title: string; subtitle?: string; items: DemoVideo[] };
  benefits: FeatureCard[];
  integrations: { title: string; subtitle?: string; footer: string; cards: FeatureCard[] };
  faqs: FaqItem[];
}

export interface PricingContent {
  hero: { title: string; subtitle: string };
  plans: PricingPlan[];
  faqs: FaqItem[];
  featuresTitle: string;
}

export interface AboutContent {
  hero: { title: string; subtitle: string };
  story: { title: string; content: string } | null;
  values: ValueItem[];
  vision: { title: string; content: string } | null;
  cta: { title: string; subtitle: string; email: string } | null;
}

export interface ContactContent {
  hero: { title: string; subtitle: string };
  email: string | null;
  phone: string | null;
}

export interface ContactMessageInput {
  name: string;
  email: string;
  subject?: string;
  message: string;
}

export interface LegalContent {
  title: string;
  body: string | null;
}
