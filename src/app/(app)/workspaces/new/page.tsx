import type { Metadata } from "next";
import { CreateWorkspaceForm } from "@/components/workspaces/create-workspace-form";

export const metadata: Metadata = { title: "Create workspace" };

export default function NewWorkspacePage() {
  return <CreateWorkspaceForm />;
}
