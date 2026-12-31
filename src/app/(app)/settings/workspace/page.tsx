import type { Metadata } from "next";
import { PageContainer, PageHeading } from "@/components/layout/page-container";
import { WorkspaceForm } from "@/components/settings/workspace-form";

export const metadata: Metadata = { title: "Workspace settings" };

export default function WorkspaceSettingsPage() {
  return (
    <PageContainer width="prose">
      <PageHeading title="Workspace" description="Manage your workspace name, handle, avatar, and visibility." />
      <div className="mt-8">
        <WorkspaceForm />
      </div>
    </PageContainer>
  );
}
