"use client";

import * as React from "react";
import { MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ProfileAssetsEditor } from "@/components/settings/profile-assets-editor";
import { SocialLinksEditor } from "@/components/settings/social-links-editor";
import {
  deleteProfileImage,
  updateProfile,
  updateProfileSocials,
  uploadProfileAvatar,
  uploadProfileBanner,
} from "@/lib/api/profiles";
import { toast } from "@/lib/toast";
import type { Profile, ProfileCustomLink, ProfileSocialLinks } from "@/types";

interface ProfileEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  profile: Profile;
  onChanged: () => Promise<void>;
}

export function ProfileEditorDialog({
  open,
  onOpenChange,
  profile,
  onChanged,
}: ProfileEditorDialogProps) {
  const [name, setName] = React.useState(profile.name);
  const [bio, setBio] = React.useState(profile.bio ?? "");
  const [location, setLocation] = React.useState(profile.location ?? "");
  const [socials, setSocials] = React.useState<ProfileSocialLinks>(profile.socials ?? {});
  const [customLinks, setCustomLinks] = React.useState<ProfileCustomLink[]>(profile.customLinks ?? []);
  const [saving, setSaving] = React.useState(false);
  const profileId = profile._id || profile.profile_id;

  React.useEffect(() => {
    if (!open) return;
    setName(profile.name);
    setBio(profile.bio ?? "");
    setLocation(profile.location ?? "");
    setSocials(profile.socials ?? {});
    setCustomLinks(profile.customLinks ?? []);
  }, [open, profile]);

  const save = async () => {
    if (!profileId || !name.trim()) return;
    setSaving(true);
    try {
      const cleanLinks = customLinks
        .map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
        .filter((link) => link.label && link.url);
      await updateProfile(profileId, {
        name: name.trim(),
        bio: bio.trim() || null,
        location: location.trim() || null,
      });
      await updateProfileSocials(profileId, socials, cleanLinks);
      await onChanged();
      onOpenChange(false);
      toast({ title: "Profile updated", variant: "success" });
    } catch {
      toast({
        title: "Couldn't update your profile",
        description: "Check that custom links start with http:// or https://.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto] p-0">
        <DialogHeader className="border-b border-line px-5 py-5 pr-14 sm:px-6">
          <DialogTitle>Edit profile</DialogTitle>
          <DialogDescription>
            Update the information visitors see on your public profile.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-7 overflow-y-auto px-5 py-1 sm:px-6">
          <ProfileAssetsEditor
            name={name || profile.name}
            avatar={profile.avatar}
            banner={profile.banner}
            onUpload={(kind, file) =>
              kind === "avatar"
                ? uploadProfileAvatar(profileId, file)
                : uploadProfileBanner(profileId, file)
            }
            onRemove={(kind) => deleteProfileImage(profileId, kind)}
            onChanged={onChanged}
          />

          <div className="grid gap-5 border-t border-line pt-6 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="profile-page-name">Display name</Label>
              <Input
                id="profile-page-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={50}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="profile-page-location">Location</Label>
              <div className="relative">
                <MapPin className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
                <Input
                  id="profile-page-location"
                  value={location}
                  onChange={(event) => setLocation(event.target.value)}
                  maxLength={100}
                  placeholder="City, country"
                  className="pl-9"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="profile-page-bio">Bio</Label>
            <Textarea
              id="profile-page-bio"
              value={bio}
              onChange={(event) => setBio(event.target.value)}
              maxLength={500}
              placeholder="Tell people what you build and care about."
              className="min-h-28"
            />
            <p className="text-right text-xs text-fg-subtle">{bio.length}/500</p>
          </div>

          <div className="border-t border-line pb-6 pt-6">
            <SocialLinksEditor
              socials={socials}
              customLinks={customLinks}
              onSocialsChange={setSocials}
              onCustomLinksChange={setCustomLinks}
            />
          </div>
        </div>

        <DialogFooter className="border-t border-line px-5 py-4 sm:px-6">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={save} loading={saving} disabled={!name.trim()}>
            Save profile
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
