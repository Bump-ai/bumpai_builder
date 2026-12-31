import type {
  AboutContent,
  BlogPost,
  ContactContent,
  ContactMessageInput,
  HomeContent,
  LegalContent,
  PricingContent,
  RoadmapItem,
  SocialLink,
} from "@/types";
import { BENEFITS, CONTACT_EMAILS, HOME_HERO, INTEGRATIONS } from "@/lib/content/site-content";
import { BLOG_POSTS, findBlogPost } from "@/content/blog";
import { TERMS_OF_SERVICE } from "@/content/terms";
import { ABOUT_CONTENT } from "@/content/about";

/**
 * Public content is code-owned by Web-App. The retired Website CMS database is
 * deliberately not queried from this application.
 */

export function getHomeContent(): Promise<HomeContent> {
  const fallback: HomeContent = {
    hero: HOME_HERO,
    demoVideos: { title: "", items: [] },
    benefits: BENEFITS,
    integrations: INTEGRATIONS,
    faqs: [],
  };
  return Promise.resolve(fallback);
}

export function getPricingContent(): Promise<PricingContent> {
  const fallback: PricingContent = {
    hero: { title: "", subtitle: "" },
    plans: [],
    faqs: [],
    featuresTitle: "",
  };
  return Promise.resolve(fallback);
}

export function getAboutContent(): Promise<AboutContent> {
  return Promise.resolve(ABOUT_CONTENT);
}

export function getContactContent(): Promise<ContactContent> {
  const fallback: ContactContent = {
    hero: { title: "", subtitle: "" },
    email: CONTACT_EMAILS.support,
    phone: null,
  };
  return Promise.resolve(fallback);
}

export function getLegalContent(page: "privacy" | "terms"): Promise<LegalContent> {
  const title = page === "privacy" ? "Privacy Policy" : "Terms of Service";
  return Promise.resolve({ title, body: page === "terms" ? TERMS_OF_SERVICE : null });
}

export function listRoadmap(): Promise<RoadmapItem[]> {
  return Promise.resolve([]);
}

export function listSocialLinks(): Promise<SocialLink[]> {
  return Promise.resolve([]);
}

export function listBlogPosts(): Promise<BlogPost[]> {
  return Promise.resolve(BLOG_POSTS);
}

export function getBlogPost(slug: string): Promise<BlogPost | null> {
  return Promise.resolve(findBlogPost(slug) ?? null);
}

/** The contact form is available to signed-out visitors. */
export async function submitContactMessage(input: ContactMessageInput): Promise<void> {
  const response = await fetch("/api/contact", { method: "POST", credentials: "omit",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  if (!response.ok || (await response.json()).received !== true) throw new Error("Unable to submit contact message.");
}
