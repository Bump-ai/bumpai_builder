import type { Metadata } from "next";
import { getPublicProfile } from "@/lib/api/profiles";
import { ProfileView } from "@/components/profile/profile-view";

export const metadata: Metadata = { title: "Profile" };

export default async function PublicProfilePage({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const normalizedUsername = username.replace(/^@/, "");
  const result = await getPublicProfile(normalizedUsername);
  return (
    <ProfileView
      result={result}
      copy={{ privateTitle: "This profile is private", notFoundTitle: "Profile not found." }}
      entityType="profile"
      requestedHandle={normalizedUsername}
    />
  );
}
