import type { Metadata } from "next";
import { PrivacyPolicyPage } from "@/components/site/privacy-policy-page";
import { privacyPolicy } from "@/content/privacy-policy";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "How BumpAI collects, uses, and protects information when you use our service.",
  ...(!privacyPolicy.publicationReady && { robots: { index: false, follow: false } }),
};

export default function PrivacyPage() {
  return <PrivacyPolicyPage />;
}
