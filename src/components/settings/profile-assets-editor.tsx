"use client";

import * as React from "react";
import { ImageIcon, Trash2, Upload } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";

type ImageKind = "avatar" | "banner";

interface ProfileAssetsEditorProps {
  name: string;
  avatar?: string | null;
  banner?: string | null;
  disabled?: boolean;
  onUpload: (kind: ImageKind, file: File) => Promise<string | null>;
  onRemove: (kind: ImageKind) => Promise<void>;
  onChanged?: () => Promise<void> | void;
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const IMAGE_LIMITS = { avatar: 5 * 1024 * 1024, banner: 10 * 1024 * 1024 };

function revokeObjectUrl(value: string | null) {
  if (value?.startsWith("blob:")) URL.revokeObjectURL(value);
}

async function readDimensions(file: File): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const dimensions = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dimensions;
  } catch {
    return null;
  }
}

export function ProfileAssetsEditor({
  name,
  avatar,
  banner,
  disabled = false,
  onUpload,
  onRemove,
  onChanged,
}: ProfileAssetsEditorProps) {
  const [avatarSource, setAvatarSource] = React.useState<string | null>(avatar ?? null);
  const [bannerSource, setBannerSource] = React.useState<string | null>(banner ?? null);
  const [busy, setBusy] = React.useState<ImageKind | null>(null);
  const avatarInput = React.useRef<HTMLInputElement>(null);
  const bannerInput = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    setAvatarSource((current) => {
      revokeObjectUrl(current);
      return avatar ?? null;
    });
  }, [avatar]);

  React.useEffect(() => {
    setBannerSource((current) => {
      revokeObjectUrl(current);
      return banner ?? null;
    });
  }, [banner]);

  React.useEffect(
    () => () => {
      revokeObjectUrl(avatarSource);
      revokeObjectUrl(bannerSource);
    },
    [avatarSource, bannerSource],
  );

  const upload = async (kind: ImageKind, file?: File) => {
    if (!file) return;
    if (!IMAGE_TYPES.has(file.type)) {
      toast({ title: "Use a PNG, JPG, or WebP image", variant: "destructive" });
      return;
    }
    if (file.size > IMAGE_LIMITS[kind]) {
      toast({
        title: `${kind === "avatar" ? "Profile image" : "Banner"} must be ${kind === "avatar" ? "5MB" : "10MB"} or smaller`,
        variant: "destructive",
      });
      return;
    }

    const dimensions = await readDimensions(file);
    if (dimensions) {
      const ratio = dimensions.width / Math.max(dimensions.height, 1);
      const unusual = kind === "avatar" ? ratio < 0.8 || ratio > 1.2 : ratio < 3.2 || ratio > 4.8;
      if (unusual) {
        toast({
          title: kind === "avatar" ? "A square image will crop best" : "A wide 4:1 image will crop best",
          description: `Selected image is ${dimensions.width} ? ${dimensions.height}px.`,
        });
      }
    }

    const localUrl = URL.createObjectURL(file);
    const setSource = kind === "avatar" ? setAvatarSource : setBannerSource;
    setSource((current) => {
      revokeObjectUrl(current);
      return localUrl;
    });
    setBusy(kind);
    try {
      const uploadedUrl = await onUpload(kind, file);
      setSource((current) => {
        revokeObjectUrl(current);
        return uploadedUrl ?? null;
      });
      await onChanged?.();
      toast({ title: `${kind === "avatar" ? "Profile image" : "Banner"} updated`, variant: "success" });
    } catch {
      setSource(kind === "avatar" ? avatar ?? null : banner ?? null);
      toast({ title: `Couldn't update ${kind === "avatar" ? "profile image" : "banner"}`, variant: "destructive" });
    } finally {
      setBusy(null);
      if (kind === "avatar" && avatarInput.current) avatarInput.current.value = "";
      if (kind === "banner" && bannerInput.current) bannerInput.current.value = "";
    }
  };

  const remove = async (kind: ImageKind) => {
    setBusy(kind);
    try {
      await onRemove(kind);
      if (kind === "avatar") setAvatarSource(null);
      else setBannerSource(null);
      await onChanged?.();
      toast({ title: `${kind === "avatar" ? "Profile image" : "Banner"} removed`, variant: "success" });
    } catch {
      toast({ title: `Couldn't remove ${kind === "avatar" ? "profile image" : "banner"}`, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="group relative aspect-[4/1] min-h-32 overflow-hidden rounded-lg border border-line bg-surface-2">
          {bannerSource ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={bannerSource} alt={`${name} banner`} className="size-full object-cover" />
          ) : (
            <div className="grid size-full place-items-center bg-gradient-to-br from-brand-soft via-surface-2 to-surface-3 text-fg-subtle">
              <ImageIcon className="size-8" aria-hidden />
            </div>
          )}
          <div className="absolute inset-x-3 bottom-3 flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => bannerInput.current?.click()}
              disabled={disabled || busy !== null}
              loading={busy === "banner"}
            >
              <Upload />
              {bannerSource ? "Change banner" : "Add banner"}
            </Button>
            {bannerSource && (
              <Button
                type="button"
                size="icon-sm"
                variant="secondary"
                aria-label="Remove banner"
                onClick={() => remove("banner")}
                disabled={disabled || busy !== null}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        </div>
        <p className="text-xs text-fg-subtle">Recommended banner: 1920 ? 480px (4:1), PNG/JPG/WebP, up to 10MB.</p>
        <input
          ref={bannerInput}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          disabled={disabled}
          onChange={(event) => upload("banner", event.target.files?.[0])}
        />
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <Avatar name={name || "Profile"} src={avatarSource} size="xl" className="size-20" />
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => avatarInput.current?.click()}
              disabled={disabled || busy !== null}
              loading={busy === "avatar"}
            >
              <Upload />
              {avatarSource ? "Change profile image" : "Add profile image"}
            </Button>
            {avatarSource && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => remove("avatar")}
                disabled={disabled || busy !== null}
              >
                <Trash2 />
                Remove
              </Button>
            )}
          </div>
          <p className="text-xs text-fg-subtle">Recommended profile image: 400 ? 400px, up to 5MB.</p>
        </div>
        <input
          ref={avatarInput}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          disabled={disabled}
          onChange={(event) => upload("avatar", event.target.files?.[0])}
        />
      </div>
    </div>
  );
}
