import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { ProductDocPage } from "@/components/docs/product-doc-page";
import { findProductDoc } from "@/content/help";

const doc = findProductDoc("faq")!;
export const metadata: Metadata = { alternates: publicCanonical("/docs/faq"), title: "Frequently asked questions · Documentation", description: doc.description };

export default function DocsFaqPage() {
  return <ProductDocPage doc={doc} />;
}
