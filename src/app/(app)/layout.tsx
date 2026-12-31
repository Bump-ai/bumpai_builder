import { AppShell } from "@/components/layout/app-shell";
import { redirect } from "next/navigation";
import { auth0 } from "@/lib/auth0";

export default async function AppGroupLayout({ children }: { children: React.ReactNode }) {
  const mockBackend =
    process.env.NEXT_PUBLIC_BUILDER_BACKEND === "browser-mock" ||
    process.env.NEXT_PUBLIC_BUILDER_BACKEND === "server-mock";
  if (!mockBackend) {
    const session = await auth0.getSession();
    if (!session) redirect("/auth/login?returnTo=%2Fdashboard");
  }
  return <AppShell>{children}</AppShell>;
}
