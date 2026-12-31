import type { Metadata } from "next";
import { PageContainer, PageHeading } from "@/components/layout/page-container";
import { ProjectSettingsView } from "@/components/settings/project/project-settings-view";

export const metadata: Metadata = { title: "Project settings" };

export default async function ProjectSettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return (
    <PageContainer width="app">
      <PageHeading title="Project Settings" description="Project details, transfer, and deletion." />
      <div className="mt-8">
        <ProjectSettingsView projectId={projectId} />
      </div>
    </PageContainer>
  );
}
