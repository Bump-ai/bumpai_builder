import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BuilderView } from "@/components/builder/builder-view";
import { auth0 } from "@/lib/auth0";

export const metadata: Metadata = { title: "Builder" };

export default async function BuilderPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const mockBackend =
    process.env.NEXT_PUBLIC_BUILDER_BACKEND === "browser-mock" ||
    process.env.NEXT_PUBLIC_BUILDER_BACKEND === "server-mock";
  if (!mockBackend) {
    const session = await auth0.getSession();
    if (!session) {
      const returnTo = `/projects/${projectId}/builder`;
      redirect(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
    }
  }
  return <BuilderView key={projectId} projectId={projectId} />;
}
