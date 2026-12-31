import type {
  Profile,
  ProfileCustomLink,
  ProfileSocialLinks,
  PublicProfileResult,
  ShowcaseCandidateProject,
  ShowcaseProjectReference,
} from "@/types";
import { ApiError, apiClient, isApiEnabled, publicApiClient, unwrapData, withFallback } from "./client";
import { authenticatedBuilderFetch } from "./authenticated-fetch";
import { normalizePublicEntityProfile } from "./public-profile";

export interface AuthProfileInput {
  sub?: string | null;
  email?: string | null;
  name?: string | null;
  picture?: string | null;
}

function unwrapProfile(value: Profile | { data?: Profile | null } | null): Profile | null {
  if (!value) return null;
  if ("data" in value) return (value as { data?: Profile | null }).data ?? null;
  return value as Profile;
}

/**
 * Synchronize Auth0 identity data with the production profile record. Web-App
 * intentionally creates/updates the local record at login instead of exposing
 * a separate `/profiles/me` endpoint.
 */
export async function syncMyProfile(user: AuthProfileInput): Promise<Profile | null> {
  if (!isApiEnabled()) return null;
  const response = await apiClient.post<Profile | { data?: Profile | null }>("/api/profiles/sync", {
    sub: user.sub,
    email: user.email,
    name: user.name,
    avatar: user.picture,
    referralCode: typeof document === 'undefined' ? undefined : /(?:^|; )bump_referral=([a-f0-9]{32})(?:;|$)/.exec(document.cookie)?.[1],
  });
  if (typeof document !== 'undefined' && document.cookie.includes('bump_referral=')) {
    document.cookie = 'bump_referral=; Path=/; Max-Age=0; SameSite=Lax';
  }
  return unwrapProfile(response);
}

export function checkUsernameAvailable(username: string): Promise<{ available: boolean }> {
  return withFallback(
    () => apiClient.get<{ available: boolean }>(`/api/profiles/check-username?username=${encodeURIComponent(username)}`),
    { available: false },
  );
}

export function updateProfile(profileId: string, patch: Partial<Profile>): Promise<Profile | null> {
  return withFallback(
    () => apiClient.put<unknown>(`/api/profiles/${profileId}`, patch).then((value) => unwrapProfile(value as Profile | { data?: Profile | null })),
    null,
  );
}

async function uploadProfileImage(
  profileId: string,
  kind: "avatar" | "banner",
  file: File,
): Promise<string | null> {
  const form = new FormData();
  form.append(kind, file);
  const response = await authenticatedBuilderFetch(`/api/profiles/${profileId}/${kind}`, {
    method: "POST",
    body: form,
  });
  const payload = (await response.json().catch(() => null)) as
    | { avatarUrl?: unknown; bannerUrl?: unknown; error?: unknown }
    | null;
  if (!response.ok) {
    throw new ApiError(
      typeof payload?.error === "string" ? payload.error : `Profile ${kind} upload failed.`,
      response.status,
    );
  }
  const value = kind === "avatar" ? payload?.avatarUrl : payload?.bannerUrl;
  return typeof value === "string" ? value : null;
}

export const uploadProfileAvatar = (profileId: string, file: File) =>
  uploadProfileImage(profileId, "avatar", file);

export const uploadProfileBanner = (profileId: string, file: File) =>
  uploadProfileImage(profileId, "banner", file);

export async function deleteProfileImage(profileId: string, kind: "avatar" | "banner"): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.delete(`/api/profiles/${profileId}/${kind}`);
}

export async function updateProfileSocials(
  profileId: string,
  socials: ProfileSocialLinks,
  customLinks: ProfileCustomLink[],
): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.put(`/api/profiles/${profileId}/socials`, { socials, customLinks });
}

export async function listProfileShowcaseCandidates(profileId: string): Promise<ShowcaseCandidateProject[]> {
  if (!isApiEnabled()) return [];
  const response = await apiClient.get<unknown>(`/api/profiles/${profileId}/projects`);
  const projects = unwrapData<unknown[]>(response);
  return Array.isArray(projects) ? projects as ShowcaseCandidateProject[] : [];
}

export async function updateProfileShowcase(
  profileId: string,
  showcaseProjects: ShowcaseProjectReference[],
): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.put(`/api/profiles/${profileId}/showcase`, { showcaseProjects });
}

export async function deleteAccount(profileId: string): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.post(`/api/profiles/${profileId}/delete-account`);
}

/**
 * Public profile by username (docs/pages/web-app/profile.md). Distinguishes
 * private (403) from not-found so the page can show the right documented state.
 * Resolves to not-found locally (no backend).
 */
export async function getPublicProfile(username: string): Promise<PublicProfileResult> {
  if (!isApiEnabled()) return { status: "not-found" };
  try {
    const [profileResponse, showcaseResponse] = await Promise.all([
      publicApiClient.get<unknown>(`/api/profiles/@${encodeURIComponent(username)}`),
      publicApiClient
        .get<unknown>(`/api/profiles/@${encodeURIComponent(username)}/showcase`)
        .catch(() => null),
    ]);
    const profile = normalizePublicEntityProfile(
      profileResponse,
      "profile",
      username,
      showcaseResponse,
    );
    return profile ? { status: "ok", profile } : { status: "not-found" };
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) return { status: "private" };
    return { status: "not-found" };
  }
}
