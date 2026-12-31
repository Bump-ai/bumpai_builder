import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { AffiliatesView } from "@/components/affiliates/affiliates-view";

export const metadata: Metadata = { alternates: publicCanonical("/affiliates"), title: "Affiliate Program" };

export default function AffiliatesPage() {
  return <AffiliatesView />;
}
