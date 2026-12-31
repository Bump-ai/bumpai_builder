import * as React from "react";
import { cn } from "@/lib/utils";
import { getInitials, avatarGradient } from "@/lib/format";

const sizes = {
  xs: "size-5 text-[9px]",
  sm: "size-7 text-[11px]",
  default: "size-9 text-xs",
  lg: "size-11 text-sm",
  xl: "size-16 text-lg",
};

export interface AvatarProps extends React.HTMLAttributes<HTMLSpanElement> {
  name?: string;
  src?: string | null;
  size?: keyof typeof sizes;
}

/** Avatar with a deterministic gradient + initials fallback. */
export function Avatar({ name, src, size = "default", className, ...props }: AvatarProps) {
  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-brand-fg ring-1 ring-line",
        !src && `bg-gradient-to-br ${avatarGradient(name)}`,
        sizes[size],
        className,
      )}
      {...props}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={name ?? ""}
          draggable={false}
          className="pointer-events-none size-full select-none object-cover"
        />
      ) : (
        <span aria-hidden>{getInitials(name)}</span>
      )}
    </span>
  );
}
