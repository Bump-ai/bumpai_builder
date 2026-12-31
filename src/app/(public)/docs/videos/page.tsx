import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { DocsVideosView } from "@/components/docs/docs-videos-view";

export const metadata: Metadata = { alternates: publicCanonical("/docs/videos"), title: "Video Tutorials" };

export default function DocsVideosPage() {
  return <div id="docs-content"><DocsVideosView /></div>;
}
