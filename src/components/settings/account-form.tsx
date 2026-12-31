"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Eye, EyeOff, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SettingsSection, SettingsFooter } from "./settings-primitives";
import { ProfileAssetsEditor } from "./profile-assets-editor";
import { SocialLinksEditor } from "./social-links-editor";
import { ShowcaseEditor } from "./showcase-editor";
import { AvailabilityIndicator } from "./availability-indicator";
import { useProfile } from "@/contexts/profile-context";
import { useAvailability } from "@/hooks/use-availability";
import { toast } from "@/lib/toast";
import {
  checkUsernameAvailable,
  deleteAccount,
  deleteProfileImage,
  listProfileShowcaseCandidates,
  updateProfile,
  updateProfileShowcase,
  updateProfileSocials,
  uploadProfileAvatar,
  uploadProfileBanner,
} from "@/lib/api/profiles";
import type { ProfileCustomLink, ProfileSocialLinks } from "@/types";

const USERNAME_RE = /^[a-zA-Z0-9_-]+$/;

function validateUsername(v: string): string | null {
  if (v.length < 3 || v.length > 25) return "Username must be 3–25 characters.";
  if (!USERNAME_RE.test(v)) return "Use only letters, numbers, hyphens, and underscores.";
  return null;
}

export function AccountForm() {
  const router = useRouter();
  const { profile, isLoading, refresh } = useProfile();

  const [name, setName] = React.useState("");
  const [username, setUsername] = React.useState("");
  const [isPublic, setIsPublic] = React.useState(false);
  const [bio, setBio] = React.useState("");
  const [location, setLocation] = React.useState("");
  const [socials, setSocials] = React.useState<ProfileSocialLinks>({});
  const [customLinks, setCustomLinks] = React.useState<ProfileCustomLink[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  const original = React.useMemo(
    () => ({
      name: profile?.name ?? "",
      username: profile?.username ?? "",
      isPublic: profile?.profileVisibility === "public",
      bio: profile?.bio ?? "",
      location: profile?.location ?? "",
      socials: profile?.socials ?? {},
      customLinks: profile?.customLinks ?? [],
    }),
    [profile],
  );

  React.useEffect(() => {
    setName(original.name);
    setUsername(original.username);
    setIsPublic(original.isPublic);
    setBio(original.bio);
    setLocation(original.location);
    setSocials(original.socials);
    setCustomLinks(original.customLinks);
  }, [original]);

  const availability = useAvailability({
    value: username,
    original: original.username,
    validate: validateUsername,
    check: (v) => checkUsernameAvailable(v).then((r) => r.available),
  });

  const hasChanges =
    name.trim() !== original.name ||
    username.trim() !== original.username ||
    isPublic !== original.isPublic ||
    bio.trim() !== original.bio ||
    location.trim() !== original.location ||
    JSON.stringify(socials) !== JSON.stringify(original.socials) ||
    JSON.stringify(customLinks) !== JSON.stringify(original.customLinks);
  const canSave = hasChanges && name.trim().length > 0 && !availability.blocksSave && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const profileId = profile?._id || profile?.profile_id || "me";
      await updateProfile(profileId, {
        name: name.trim(),
        username: username.trim() || null,
        profileVisibility: isPublic ? "public" : "private",
        bio: bio.trim() || null,
        location: location.trim() || null,
      });
      const cleanLinks = customLinks
        .map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
        .filter((link) => link.label && link.url);
      await updateProfileSocials(profileId, socials, cleanLinks);
      await refresh();
      toast({ title: "Account updated", variant: "success" });
    } catch {
      toast({ title: "Couldn't save your changes", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const profileId = profile?._id || profile?.profile_id || "me";
  const loadShowcaseProjects = React.useCallback(
    () => listProfileShowcaseCandidates(profileId),
    [profileId],
  );

  const confirmDelete = async () => {
    setDeleting(true);
    try {
      await deleteAccount(profile?._id || profile?.profile_id || "me");
      router.push("/welcome");
    } catch {
      toast({ title: "Couldn't delete your account", variant: "destructive" });
      setDeleting(false);
    }
  };

  if (isLoading) {
    return <div className="h-64 rounded-lg border border-line bg-surface-1" />;
  }

  return (
    <div className="flex flex-col gap-6">
      <SettingsSection>
        <div className="flex flex-col gap-5">
          <ProfileAssetsEditor
            name={name || profile?.name || "Profile"}
            avatar={profile?.avatar}
            banner={profile?.banner}
            onUpload={(kind, file) =>
              kind === "avatar"
                ? uploadProfileAvatar(profileId, file)
                : uploadProfileBanner(profileId, file)
            }
            onRemove={(kind) => deleteProfileImage(profileId, kind)}
            onChanged={refresh}
          />

          <div className="flex max-w-md flex-col gap-2">
            <Label htmlFor="display-name">Display name</Label>
            <Input id="display-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} />
          </div>

          <div className="flex max-w-md flex-col gap-2">
            <Label htmlFor="email">Email address</Label>
            <Input id="email" type="email" value={profile?.email ?? ""} disabled readOnly placeholder="—" />
            <p className="text-xs text-fg-subtle">Used to sign in. This can&apos;t be changed.</p>
          </div>

          <div className="flex max-w-md flex-col gap-2">
            <Label htmlFor="username">Username</Label>
            <div className="relative flex items-center">
              <Input
                id="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                aria-invalid={availability.status === "invalid" || availability.status === "taken" ? true : undefined}
                className="pr-9"
                placeholder="your-handle"
              />
              <span className="absolute right-3">
                <AvailabilityIndicator status={availability.status} />
              </span>
            </div>
            {availability.error ? (
              <p className="text-xs text-danger-text">{availability.error}</p>
            ) : (
              username.trim() && (
                <p className="text-xs text-fg-subtle">
                  Your public profile:{" "}
                  <Link href={`/profile/${username.trim()}`} className="text-brand-text hover:underline">
                    /profile/{username.trim()}
                  </Link>
                </p>
              )
            )}
          </div>

          <div className="flex max-w-2xl flex-col gap-2 border-t border-line pt-5">
            <Label htmlFor="profile-bio">Bio</Label>
            <Textarea
              id="profile-bio"
              value={bio}
              onChange={(event) => setBio(event.target.value)}
              maxLength={500}
              placeholder="Tell people what you build and care about."
              className="min-h-28"
            />
            <p className="text-right text-xs text-fg-subtle">{bio.length}/500</p>
          </div>

          <div className="flex max-w-md flex-col gap-2">
            <Label htmlFor="profile-location">Location</Label>
            <div className="relative">
              <MapPin className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
              <Input
                id="profile-location"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                maxLength={100}
                placeholder="City, country"
                className="pl-9"
              />
            </div>
          </div>

          <div className="flex max-w-md items-start justify-between gap-4 border-t border-line pt-5">
            <div className="flex flex-col gap-0.5">
              <span className="flex items-center gap-2 text-sm font-medium text-fg">
                {isPublic ? <Eye className="size-4 text-fg-subtle" /> : <EyeOff className="size-4 text-fg-subtle" />}
                Profile visibility
              </span>
              <p className="text-sm text-fg-muted">
                {isPublic ? "Your profile is visible to anyone." : "Your profile is private."}
              </p>
            </div>
            <Switch checked={isPublic} onCheckedChange={setIsPublic} aria-label="Profile visibility" />
          </div>
        </div>

        <SettingsFooter>
          <Button onClick={save} disabled={!canSave} loading={saving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </SettingsFooter>
      </SettingsSection>

      <SettingsSection title="Links" description="Add social profiles and custom links to your public profile.">
        <SocialLinksEditor
          socials={socials}
          customLinks={customLinks}
          onSocialsChange={setSocials}
          onCustomLinksChange={setCustomLinks}
        />
        <SettingsFooter>
          <Button onClick={save} disabled={!canSave} loading={saving}>
            {saving ? "Saving..." : "Save links"}
          </Button>
        </SettingsFooter>
      </SettingsSection>

      <SettingsSection
        title="Project showcase"
        description="Choose and arrange the public projects displayed on your profile."
      >
        <ShowcaseEditor
          initialSelection={profile?.showcaseProjects}
          loadProjects={loadShowcaseProjects}
          onSave={(selection) => updateProfileShowcase(profileId, selection)}
        />
      </SettingsSection>

      <SettingsSection title="Delete account" description="Permanently delete your account and all associated data.">
        <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
          Delete account
        </Button>
      </SettingsSection>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete your account?</DialogTitle>
            <DialogDescription>
              This permanently deletes your account, profile, and personal data. Workspaces you own must be
              transferred or deleted first. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDelete} loading={deleting}>
              Delete account
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
