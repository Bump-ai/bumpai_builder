import type { Metadata } from "next";
import { PageContainer } from "@/components/layout/page-container";
import { GitHubGitSettings } from "@/components/builder/connectors/github-git-settings";

export const metadata: Metadata = { title: "Git connections" };
export default function GitSettingsPage() {
  return <PageContainer width="wide"><GitHubGitSettings /></PageContainer>;
}
