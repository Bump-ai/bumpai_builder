"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Camera, ExternalLink, Globe, LoaderCircle, Lock, MapPin, Pencil, UserRound } from "lucide-react";
import { SiGithub, SiInstagram, SiX, SiYoutube } from "react-icons/si";
import { FaLinkedin } from "react-icons/fa6";
import type {
  Profile,
  ProfileSocialLinks,
  PublicEntityProfile,
  PublicProfileResult,
  ShowcaseCandidateProject,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/avatar";
import { EmptyState } from "@/components/ui/empty-state";
import { ProfileEditorDialog } from "@/components/profile/profile-editor-dialog";
import { ShowcaseEditor } from "@/components/settings/showcase-editor";
import { useProfile } from "@/contexts/profile-context";
import {
  listProfileShowcaseCandidates,
  uploadProfileAvatar,
  updateProfileShowcase,
} from "@/lib/api/profiles";
import { toast } from "@/lib/toast";

interface Copy {
  privateTitle: string;
  notFoundTitle: string;
}

/** Public profile / workspace page (docs: profile.md, workspace-public.md). */
export function ProfileView({
  result,
  copy,
  entityType,
  requestedHandle,
}: {
  result: PublicProfileResult;
  copy: Copy;
  entityType: "profile" | "workspace";
  requestedHandle: string;
}) {
  const router = useRouter();
  const { profile: signedInProfile, isLoading: isProfileLoading, refresh } = useProfile();
  const [editOpen, setEditOpen] = React.useState(false);
  const [ownerProjects, setOwnerProjects] = React.useState<ShowcaseCandidateProject[]>([]);
  const normalizedRequestedHandle = requestedHandle.replace(/^@/, "");
  const signedInProfileId = signedInProfile?._id || signedInProfile?.profile_id;
  const publicProfileId = result.status === "ok" ? result.profile.id : null;
  const isPersonalOwner =
    entityType === "profile" &&
    Boolean(signedInProfile) &&
    (
      Boolean(publicProfileId && signedInProfileId && publicProfileId === signedInProfileId) ||
      (
        Boolean(signedInProfile?.username) &&
        signedInProfile?.username?.toLowerCase() === normalizedRequestedHandle.toLowerCase()
      )
    );
  const profileId = signedInProfileId;

  const loadOwnerProjects = React.useCallback(async () => {
    if (!isPersonalOwner || !profileId) return [];
    const projects = await listProfileShowcaseCandidates(profileId);
    setOwnerProjects(projects);
    return projects;
  }, [isPersonalOwner, profileId]);

  React.useEffect(() => {
    if (isPersonalOwner) void loadOwnerProjects();
  }, [isPersonalOwner, loadOwnerProjects]);

  const refreshProfile = React.useCallback(async () => {
    await refresh();
    router.refresh();
  }, [refresh, router]);

  const uploadPersonalAvatar = React.useCallback(async (file: File) => {
    if (!profileId) throw new Error("Profile is unavailable");
    await uploadProfileAvatar(profileId, file);
    await refreshProfile();
  }, [profileId, refreshProfile]);

  const ownerProfile = isPersonalOwner && signedInProfile
    ? toOwnerPublicProfile(signedInProfile, normalizedRequestedHandle, ownerProjects)
    : null;
  const resolvedProfile = result.status === "ok"
    ? { ...result.profile, isOwner: result.profile.isOwner || isPersonalOwner }
    : ownerProfile;

  if (entityType === "profile" && isProfileLoading && result.status !== "ok") {
    return (
      <Shell wide>
        <div className="h-52 animate-pulse rounded-xl border border-line bg-surface-2" />
        <div className="mt-5 h-32 animate-pulse rounded-xl border border-line bg-surface-1" />
      </Shell>
    );
  }

  if (result.status === "private" && !resolvedProfile) {
    return (
      <Shell>
        <EmptyState icon={<Lock />} title={copy.privateTitle} description="You don’t have access to view this page." />
      </Shell>
    );
  }

  if (result.status === "not-found" && !resolvedProfile) {
    return (
      <Shell>
        <EmptyState
          icon={<UserRound />}
          title={copy.notFoundTitle}
          description="This page doesn’t exist or isn’t available yet."
          action={
            <Button asChild variant="secondary">
              <Link href="/">Go Home</Link>
            </Button>
          }
        />
      </Shell>
    );
  }

  if (!resolvedProfile) return null;
  const p = resolvedProfile;
  const isOwner = p.isOwner;

  if (entityType === "workspace") {
    return <WorkspaceIdentityView profile={p} />;
  }

  return (
    <Shell wide>
      {isOwner && (
        <div className="mb-4 flex items-center justify-between gap-3">
          <Button asChild variant="ghost" size="sm" className="-ml-2 text-fg-muted">
            <Link href="/dashboard">Back to Dashboard</Link>
          </Button>
          {isPersonalOwner && (
            <Button type="button" variant="secondary" size="sm" onClick={() => setEditOpen(true)}>
              <Pencil />
              Edit profile
            </Button>
          )}
        </div>
      )}
      <ProfileBanner
        profile={p}
        onAvatarUpload={isPersonalOwner ? uploadPersonalAvatar : undefined}
      />
      <ProfileInfo profile={p} />
      <ProfileStats profile={p} />
      {isPersonalOwner && signedInProfile && profileId ? (
        <div className="mt-8 border-t border-line pt-7">
          <ShowcaseEditor
            initialSelection={signedInProfile.showcaseProjects}
            loadProjects={loadOwnerProjects}
            onSave={async (selection) => {
              await updateProfileShowcase(profileId, selection);
              await refreshProfile();
            }}
          />
        </div>
      ) : (
        <ProfileShowcase profile={p} />
      )}

      {isPersonalOwner && signedInProfile && (
        <ProfileEditorDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          profile={signedInProfile}
          onChanged={refreshProfile}
        />
      )}
    </Shell>
  );
}

function WorkspaceIdentityView({ profile }: { profile: PublicEntityProfile }) {
  return (
    <Shell>
      <div className="rounded-xl border border-line bg-surface-1 px-6 py-10 text-center shadow-card sm:px-10">
        <Avatar
          name={profile.name}
          src={profile.avatar}
          size="xl"
          className="mx-auto size-24 ring-4 ring-canvas"
        />
        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-fg">{profile.name}</h1>
        <p className="mt-1 text-sm text-fg-subtle">@{profile.handle}</p>
        <p className="mx-auto mt-4 max-w-md text-sm leading-relaxed text-fg-muted">
          Workspace profile
        </p>
      </div>
    </Shell>
  );
}

function toOwnerPublicProfile(
  profile: Profile,
  requestedHandle: string,
  candidates: ShowcaseCandidateProject[],
): PublicEntityProfile {
  const eligible = candidates.filter(
    (project) => project.isPublished && project.publishVisibility === "public",
  );
  const candidateMap = new Map(eligible.map((project) => [project.id, project]));
  const showcaseProjects = [...(profile.showcaseProjects ?? [])]
    .sort((a, b) => a.order - b.order)
    .flatMap((item) => {
      const project = candidateMap.get(item.projectId);
      return project
        ? [{
            id: project.id,
            name: project.name,
            screenshotUrl: project.screenshotUrl,
            liveUrl: project.liveUrl,
          }]
        : [];
    });
  return {
    id: profile._id || profile.profile_id,
    entityType: "profile",
    name: profile.name,
    handle: profile.username || requestedHandle,
    avatar: profile.avatar ?? null,
    banner: profile.banner ?? null,
    bio: profile.bio ?? null,
    location: profile.location ?? null,
    socials: profile.socials ?? {},
    customLinks: profile.customLinks ?? [],
    showcaseProjects,
    publicProjectCount: eligible.length,
    activityStats: {
      totalEdits: 0,
      activeDays: 0,
      firstEditAt: profile.created_at ?? null,
      lastEditAt: null,
    },
    visibility: profile.profileVisibility === "private" ? "private" : "public",
    isOwner: true,
  };
}

function Shell({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-[100dvh] bg-canvas">
      <div className={`mx-auto w-full px-3 py-6 sm:px-5 ${wide ? "max-w-5xl" : "max-w-2xl"}`}>{children}</div>
    </div>
  );
}

function ProfileBanner({
  profile,
  onAvatarUpload,
}: {
  profile: PublicEntityProfile;
  onAvatarUpload?: (file: File) => Promise<void>;
}) {
  const avatarInput = React.useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = React.useState(false);

  const selectAvatar = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onAvatarUpload) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      toast({ title: "Choose a PNG, JPG, or WebP image", variant: "destructive" });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: "Profile image must be 5MB or smaller", variant: "destructive" });
      return;
    }
    setUploading(true);
    try {
      await onAvatarUpload(file);
      toast({ title: "Profile image updated", variant: "success" });
    } catch {
      toast({ title: "Couldn't update profile image", variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="relative">
      <div className="relative h-40 w-full overflow-hidden rounded-xl border border-line bg-canvas sm:h-52">
        {profile.banner ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={profile.banner} alt="" className="size-full object-cover" />
        ) : (
          <div aria-hidden className="absolute inset-0 overflow-hidden">
            <div className="ambient-lobe-enter ambient-lobe-enter-primary absolute inset-0 bg-[radial-gradient(70%_120%_at_24%_0%,hsl(var(--ambient)),transparent_72%)]" />
            <div className="ambient-lobe-enter ambient-lobe-enter-secondary absolute inset-0 bg-[radial-gradient(70%_120%_at_76%_4%,hsl(var(--ambient-alt)),transparent_72%)]" />
            <div className="ambient-sparkle-enter absolute -inset-x-8 -top-20 h-[360px]" />
            <div className="ambient-vignette-enter absolute inset-0 bg-[radial-gradient(120%_120%_at_50%_0%,transparent_36%,hsl(var(--ambient-edge)))]" />
          </div>
        )}
      </div>
      <div className="-mt-10 ml-5">
        {onAvatarUpload ? (
          <>
            <button
              type="button"
              onClick={() => avatarInput.current?.click()}
              disabled={uploading}
              aria-label="Change profile image"
              className="group relative rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-wait"
            >
              <Avatar name={profile.name} src={profile.avatar} size="xl" className="ring-4 ring-canvas" />
              <span className="absolute inset-0 grid place-items-center rounded-full bg-black/0 text-white opacity-0 transition-[background-color,opacity] group-hover:bg-black/50 group-hover:opacity-100 group-focus-visible:bg-black/50 group-focus-visible:opacity-100 group-disabled:bg-black/50 group-disabled:opacity-100">
                {uploading ? (
                  <LoaderCircle className="size-5 animate-spin" aria-hidden />
                ) : (
                  <Camera className="size-5" aria-hidden />
                )}
              </span>
            </button>
            <input
              ref={avatarInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={selectAvatar}
            />
          </>
        ) : (
          <Avatar name={profile.name} src={profile.avatar} size="xl" className="ring-4 ring-canvas" />
        )}
      </div>
    </div>
  );
}

function ProfileInfo({ profile }: { profile: PublicEntityProfile }) {
  return (
    <div className="mt-4 flex flex-col gap-3 px-1">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-fg">{profile.name}</h1>
        <span className="text-sm text-fg-subtle">@{profile.handle}</span>
      </div>
      {profile.bio && <p className="max-w-2xl text-sm leading-relaxed text-fg-muted">{profile.bio}</p>}
      <div className="flex flex-wrap items-center gap-4 text-sm text-fg-subtle">
        {profile.location && (
          <span className="flex items-center gap-1.5">
            <MapPin className="size-4" />
            {profile.location}
          </span>
        )}
        <SocialLinks socials={profile.socials} />
      </div>
      {profile.customLinks.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {profile.customLinks.map((link, i) => (
            <a
              key={i}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 rounded-md border border-line bg-surface-1 px-3 py-1.5 text-sm text-fg-muted transition-colors hover:border-line-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <Globe className="size-3.5" />
              {link.label}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function ProfileStats({ profile }: { profile: PublicEntityProfile }) {
  const activeFor = formatActiveDuration(profile.activityStats.firstEditAt);
  return (
    <div className="mt-6 flex flex-wrap gap-x-8 gap-y-3 border-y border-line px-1 py-4">
      <div className="flex items-baseline gap-2">
        <strong className="text-lg font-semibold text-fg">{profile.publicProjectCount}</strong>
        <span className="text-sm text-fg-muted">Public projects</span>
      </div>
      <div className="flex items-baseline gap-2">
        <strong className="text-lg font-semibold text-fg">{profile.showcaseProjects.length}</strong>
        <span className="text-sm text-fg-muted">Featured</span>
      </div>
      <div className="flex items-baseline gap-2">
        <strong className="text-lg font-semibold text-fg">{profile.activityStats.totalEdits}</strong>
        <span className="text-sm text-fg-muted">Total edits</span>
      </div>
      <div className="flex items-baseline gap-2">
        <strong className="text-lg font-semibold text-fg">{profile.activityStats.activeDays}</strong>
        <span className="text-sm text-fg-muted">Days active</span>
      </div>
      {activeFor && (
        <div className="flex items-baseline gap-2">
          <strong className="text-lg font-semibold text-fg">{activeFor}</strong>
          <span className="text-sm text-fg-muted">Active for</span>
        </div>
      )}
    </div>
  );
}

function formatActiveDuration(value: string | null): string | null {
  if (!value) return null;
  const startedAt = new Date(value);
  if (Number.isNaN(startedAt.getTime())) return null;
  const elapsedDays = Math.max(
    1,
    Math.floor((Date.now() - startedAt.getTime()) / (24 * 60 * 60 * 1000)) + 1,
  );
  if (elapsedDays < 60) return `${elapsedDays} ${elapsedDays === 1 ? "day" : "days"}`;
  const months = Math.max(1, Math.floor(elapsedDays / 30));
  return `${months} ${months === 1 ? "month" : "months"}`;
}

const SOCIAL_ICONS: {
  key: keyof ProfileSocialLinks;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
}[] = [
  { key: "github", icon: SiGithub, label: "GitHub" },
  { key: "x", icon: SiX, label: "X" },
  { key: "linkedin", icon: FaLinkedin, label: "LinkedIn" },
  { key: "instagram", icon: SiInstagram, label: "Instagram" },
  { key: "youtube", icon: SiYoutube, label: "YouTube" },
];

function SocialLinks({ socials }: { socials: ProfileSocialLinks }) {
  const items = SOCIAL_ICONS.filter((s) => socials[s.key]);
  if (items.length === 0) return null;
  return (
    <div className="flex items-center gap-1">
      {items.map(({ key, icon: Icon, label }) => (
        <a
          key={key}
          href={socials[key] as string}
          target="_blank"
          rel="noreferrer"
          aria-label={label}
          className="grid size-8 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <Icon className="size-4" />
        </a>
      ))}
    </div>
  );
}

function ProfileShowcase({ profile }: { profile: PublicEntityProfile }) {
  if (profile.showcaseProjects.length === 0) {
    return (
      <div className="mt-8">
        <EmptyState
          icon={<Globe />}
          title="No apps yet"
          description={profile.isOwner ? "Showcase your published apps here." : "This showcase is empty."}
        />
      </div>
    );
  }

  return (
    <div className="mt-8 flex flex-col gap-4">
      <h2 className="px-1 text-sm font-semibold text-fg">Showcase</h2>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4">
        {profile.showcaseProjects.map((proj) => (
          <div
            key={proj.id}
            className="group flex flex-col overflow-hidden rounded-lg border border-line bg-surface-1 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:shadow-card-hover"
          >
            <div className="aspect-video w-full overflow-hidden bg-surface-2">
              {proj.screenshotUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={proj.screenshotUrl} alt="" className="size-full object-cover" />
              )}
            </div>
            <div className="flex items-center justify-between gap-2 p-3">
              <span className="truncate text-sm font-medium text-fg">{proj.name}</span>
              {proj.liveUrl && (
                <a
                  href={proj.liveUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${proj.name}`}
                  className="grid size-7 shrink-0 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <ExternalLink className="size-4" />
                </a>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
