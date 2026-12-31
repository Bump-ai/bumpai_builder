import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { getLegalContent } from "@/lib/api/content";
import { LegalPage } from "@/components/site/legal-page";

export const metadata: Metadata = {
  alternates: publicCanonical("/terms"),
  title: "Terms of Service",
  description: "The terms that govern access to and use of BumpAI.",
};

export default async function TermsPage() {
  const content = await getLegalContent("terms");
  return <LegalPage content={content} emptyText="No terms of service content found." />;
}
