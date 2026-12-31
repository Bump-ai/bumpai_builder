"use client";

import Link from "next/link";
import { UserRound } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

interface CreatorAvatarLinkProps {
  name?: string | null;
  avatar?: string | null;
  username?: string | null;
  interactive?: boolean;
  className?: string;
}

export function CreatorAvatarLink({
  name,
  avatar,
  username,
  interactive = true,
  className,
}: CreatorAvatarLinkProps) {
  const normalizedUsername = username?.trim();
  const avatarContent =
    name || avatar ? (
      <Avatar name={name ?? undefined} src={avatar ?? null} />
    ) : (
      <span
        className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-3 text-fg-subtle ring-1 ring-line"
        aria-hidden="true"
      >
        <UserRound className="size-4" />
      </span>
    );

  if (!interactive || !normalizedUsername) {
    return (
      <span className={cn("inline-flex shrink-0 rounded-full", className)} aria-label={name ?? "Creator unavailable"}>
        {avatarContent}
      </span>
    );
  }

  return (
    <Link
      href={`/profile/${encodeURIComponent(normalizedUsername)}`}
      data-no-project-drag
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      aria-label={`View ${name || normalizedUsername}'s profile`}
      title={`View ${name || normalizedUsername}'s profile`}
      className={cn(
        "relative z-20 inline-flex shrink-0 rounded-full transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface-1",
        className,
      )}
    >
      {avatarContent}
    </Link>
  );
}
