"use client";

import * as React from "react";
import { ImageOff, Loader2 } from "lucide-react";
import { resolveAuthenticatedImageUrl } from "@/lib/api/authenticated-resource";
import { cn } from "@/lib/utils";

export function AuthenticatedImage({
  src,
  alt,
  className,
  ...props
}: Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src"> & { src: string }) {
  const [resolvedSource, setResolvedSource] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    setResolvedSource(null);
    setFailed(false);

    void resolveAuthenticatedImageUrl(src)
      .then((source) => {
        if (active) setResolvedSource(source);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
    };
  }, [src]);

  if (!resolvedSource) {
    return (
      <span
        role="img"
        aria-label={failed ? `${alt || "Image"} failed to load` : `Loading ${alt || "image"}`}
        className={cn(
          "inline-grid place-items-center overflow-hidden bg-surface-2 text-fg-subtle",
          className,
        )}
      >
        {failed ? (
          <ImageOff className="size-1/3 min-h-3 min-w-3" aria-hidden />
        ) : (
          <Loader2 className="size-1/3 min-h-3 min-w-3 animate-spin" aria-hidden />
        )}
      </span>
    );
  }

  // The protected URL has already been fetched with a bearer token and converted
  // to a local blob URL, so the browser can safely render it as a normal image.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={resolvedSource} alt={alt} className={className} {...props} />;
}
