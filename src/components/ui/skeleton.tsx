import { cn } from "@/lib/utils";

/** Layout-preserving placeholder with a low-amplitude pulse (not a shimmer sweep). */
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden
      className={cn("animate-pulse rounded-md bg-surface-2", className)}
      style={{ animationDuration: "1.6s" }}
      {...props}
    />
  );
}
