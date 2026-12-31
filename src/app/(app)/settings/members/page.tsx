import type { Metadata } from "next";
import { PageContainer } from "@/components/layout/page-container";
import { MembersView } from "@/components/settings/members/members-view";

export const metadata: Metadata = { title: "Members" };

export default function MembersSettingsPage() {
  return (
    <PageContainer width="wide">
      <MembersView />
    </PageContainer>
  );
}
