import type { Metadata } from "next";
import { PageContainer, PageHeading } from "@/components/layout/page-container";
import { ConnectorSettings } from "@/components/settings/connector-settings";

export const metadata: Metadata = { title: "Connector settings" };

export default async function ConnectorSettingsPage({ searchParams }: { searchParams: Promise<{ workspace?: string | string[]; connector?: string | string[]; admin?: string | string[] }> }) {
  const { workspace, connector, admin } = await searchParams;
  return <PageContainer width="wide">
    <PageHeading title="Connector settings" />
    <ConnectorSettings administration={typeof admin === 'string' ? admin : undefined} workspaceId={typeof workspace === "string" ? workspace : undefined} initialConnector={typeof connector === "string" ? connector : undefined} />
  </PageContainer>;
}
