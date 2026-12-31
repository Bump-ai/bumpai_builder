import type { Metadata } from "next";
import { SharedPreview } from "@/components/builder/preview/shared-preview";

export const metadata: Metadata = { title: "Shared preview", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function SharedPreviewPage() {
  return <SharedPreview />;
}
