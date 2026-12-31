import type { Metadata } from "next";
import { getPublicWorkspace } from "@/lib/api/workspaces";
import { ProfileView } from "@/components/profile/profile-view";

export const metadata: Metadata = { title: "Workspace" };

export default async function PublicWorkspacePage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  const result = await getPublicWorkspace(handle);
  return (
    <ProfileView
      result={result}
      copy={{ privateTitle: "This workspace is private", notFoundTitle: "Workspace not found." }}
      entityType="workspace"
      requestedHandle={handle}
    />
  );
}
