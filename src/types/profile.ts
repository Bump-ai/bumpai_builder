/**
 * User profile. Shape follows docs/architecture/providers-and-contexts.md
 * (ProfileContext) and docs/pages/web-app/account-settings.md.
 */
export type ProfileVisibility = "public" | "private";

export interface Profile {
  _id?: string;
  profile_id: string;
  name: string;
  email: string;
  avatar?: string | null;
  banner?: string | null;
  phone_number?: string | null;
  username?: string | null;
  profileVisibility?: ProfileVisibility;
  bio?: string | null;
  location?: string | null;
  socials?: ProfileSocialLinks;
  customLinks?: ProfileCustomLink[];
  showcaseProjects?: ShowcaseProjectReference[];
  role?: string;
  plan_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

/**
 * Public profile / workspace page (docs/pages/web-app/profile.md,
 * workspace-public.md). Entity-agnostic — the same view serves `/profile/:username`
 * and `/w/:handle`. All fields are backend-owned; the page renders
 * loading → private → not-found locally until connected.
 */
export interface ShowcaseProject {
  id: string;
  name: string;
  screenshotUrl: string | null;
  liveUrl: string | null;
}

export interface ShowcaseProjectReference {
  projectId: string;
  order: number;
}

export interface ShowcaseCandidateProject {
  id: string;
  aiProjectId: string;
  name: string;
  screenshotUrl: string | null;
  liveUrl: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  lastPublishedAt?: string | null;
  publishVisibility: "public" | "workspace" | "selected";
  isPublished: boolean;
}

export interface ProfileSocialLinks {
  github?: string | null;
  x?: string | null;
  linkedin?: string | null;
  instagram?: string | null;
  youtube?: string | null;
}

export interface ProfileCustomLink {
  label: string;
  url: string;
}

export interface ProfileActivityStats {
  totalEdits: number;
  activeDays: number;
  firstEditAt: string | null;
  lastEditAt: string | null;
}

export interface PublicEntityProfile {
  id: string;
  entityType: "profile" | "workspace";
  name: string;
  handle: string;
  avatar: string | null;
  banner: string | null;
  bio: string | null;
  location: string | null;
  socials: ProfileSocialLinks;
  customLinks: ProfileCustomLink[];
  showcaseProjects: ShowcaseProject[];
  publicProjectCount: number;
  activityStats: ProfileActivityStats;
  visibility: ProfileVisibility;
  isOwner: boolean;
}

export type PublicProfileResult =
  | { status: "ok"; profile: PublicEntityProfile }
  | { status: "private" }
  | { status: "not-found" };
