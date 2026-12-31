import type { FeatureCard, HeroContent } from "@/types";

/**
 * Documented fallback content for the public site — the exact copy the docs
 * specify (docs/pages/website/landing.md, pricing.md, contact.md). These mirror
 * the hard-coded fallbacks the real app uses when the content API returns
 * nothing; unspecified pieces (FAQ text, plan tiers, roadmap, blog) stay empty.
 */

export const HOME_HERO: HeroContent = {
  titleLine1: "Idea to App",
  titleLine2: "in minutes.",
  subtitle: "Build mobile & web apps with AI. No coding required.",
  tagline: "Free to start • No credit card required • Build unlimited apps",
};

/** Benefit cards — documented titles + icons (BenefitsSection defaults). */
export const BENEFITS: FeatureCard[] = [
  { icon: "clock", title: "Save time" },
  { icon: "dollar", title: "Save money" },
  { icon: "infinity", title: "Unlimited scope" },
];

/** Integration capability cards — documented titles (IntegrationsSection defaults). */
export const INTEGRATIONS = {
  title: "Everything you need",
  footer: "Plus 2750+ integrations including Stripe, Twilio, Google APIs, and custom webhooks",
  cards: [
    { icon: "lock", title: "Authentication" },
    { icon: "layout", title: "User Interface" },
    { icon: "database", title: "Database" },
    { icon: "shield", title: "Secure Code" },
    { icon: "trending-up", title: "Scale effortlessly" },
    { icon: "download", title: "Export" },
  ] satisfies FeatureCard[],
};

/** Enterprise panel — documented hard-coded copy (Pricing page). */
export const ENTERPRISE_PLAN = {
  name: "Enterprise Plan",
  features: ["Unlimited Messages", "Dedicated Architect", "Premium Support"],
  cta: "Contact Sales",
};

/** Feature comparison — documented lists (Pricing page). */
export const FEATURES_SUBTITLE = "Everything you need to build amazing apps";
export const FEATURES_AVAILABLE_NOW = INTEGRATIONS.cards.map((c) => c.title);
export const FEATURES_COMING_SOON = [
  "Integrations",
  "Backend support for Supabase",
  "Payment services",
  "Flutter",
];

/** Contact info helper copy — documented subtitles (Contact page). */
export const CONTACT_INFO = {
  emailSubtitle: "We typically respond within 24 hours",
  phoneSubtitle: "Monday - Friday, 9am-5pm GMT",
};

/** Public Bump AI contact addresses. */
export const CONTACT_EMAILS = {
  support: process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "support@builder.example.com",
} as const;
