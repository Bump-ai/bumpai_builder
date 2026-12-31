import { publicCanonical } from "@/lib/content/public-seo";
import { LandingExperience } from "@/components/site/landing-experience";
import { auth0 } from "@/lib/auth0";
import { redirect } from "next/navigation";

export const metadata = {
  alternates: publicCanonical("/"),
  title: { absolute: "Bump AI — Build web apps with your choice of AI" },
  description:
    "Build and preview web apps with Bump’s AI or your own API key. Edit the code, connect Shopify or PostgreSQL, sync to GitHub, and publish on your domain.",
};

export default async function LandingPage({
  searchParams,
}: {
  searchParams: Promise<{ homepage?: string | string[] }>;
}) {
  const mockBackend =
    process.env.NEXT_PUBLIC_BUILDER_BACKEND === "browser-mock" ||
    process.env.NEXT_PUBLIC_BUILDER_BACKEND === "server-mock";

  const session = mockBackend ? null : await auth0.getSession();
  const { homepage } = await searchParams;
  if (session && homepage !== "1") redirect("/dashboard");
  return <LandingExperience signedIn={Boolean(session)} />;
}
