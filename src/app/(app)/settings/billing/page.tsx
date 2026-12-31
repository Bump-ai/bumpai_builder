import type { Metadata } from "next";
import { PageContainer, PageHeading } from "@/components/layout/page-container";
import { BillingView } from "@/components/billing/billing-view";

export const metadata: Metadata = { title: "Plans & credit usage" };

export default async function SettingsBillingPage({ searchParams }: { searchParams: Promise<{ workspace?: string | string[] }> }) {
  const { workspace } = await searchParams;
  return (
    <PageContainer width="wide">
      <PageHeading title="Plans & credit usage" description="Manage your subscription plan and credit balance." />
      <div className="mt-8">
        <BillingView today={new Date().toISOString().slice(0, 10)}
          workspaceId={typeof workspace === "string" && /^[a-f0-9]{24}$/.test(workspace) ? workspace : undefined} />
      </div>
    </PageContainer>
  );
}
