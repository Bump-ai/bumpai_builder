import type { Metadata } from "next";
import { PageContainer, PageHeading } from "@/components/layout/page-container";
import { PrivacySettings } from "@/components/settings/privacy-settings";

export const metadata: Metadata = { title: "Privacy & Security" };

export default function PrivacySettingsPage() {
  return (
    <PageContainer width="prose">
      <PageHeading title="Privacy & Security" description="Control access, invite links, publishing, and data collection." />
      <div className="mt-8">
        <PrivacySettings />
      </div>
    </PageContainer>
  );
}
