import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { ProductDocPage } from "@/components/docs/product-doc-page";
import { findProductDoc } from "@/content/help";

const doc = findProductDoc("welcome")!;
export const metadata: Metadata = { alternates: publicCanonical("/docs"), title: "Welcome to Bump AI · Documentation", description: doc.description };

export default function DocsPage() {
  return <ProductDocPage doc={doc} />;
}
