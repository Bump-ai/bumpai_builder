import type { Metadata } from "next";
import { PageContainer, PageHeading } from "@/components/layout/page-container";
import { AccountForm } from "@/components/settings/account-form";

export const metadata: Metadata = { title: "Account settings" };

export default function AccountSettingsPage() {
  return (
    <PageContainer width="prose">
      <PageHeading title="Account" description="Manage your display name, username, and profile visibility." />
      <div className="mt-8">
        <AccountForm />
      </div>
    </PageContainer>
  );
}
