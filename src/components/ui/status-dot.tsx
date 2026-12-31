import { cn } from "@/lib/utils";

type Tone = "brand" | "success" | "muted" | "danger";

const toneMap: Record<Tone, string> = {
  brand: "bg-brand",
  success: "bg-success",
  muted: "bg-fg-subtle",
  danger: "bg-danger",
};

export function StatusDot({
  tone = "muted",
  pulse = false,
  className,
}: {
  tone?: Tone;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("relative inline-flex size-2 shrink-0", className)} aria-hidden>
      {pulse && (
        <span
          className={cn("absolute inline-flex size-full animate-ping rounded-full opacity-60", toneMap[tone])}
        />
      )}
      <span className={cn("relative inline-flex size-2 rounded-full", toneMap[tone])} />
    </span>
  );
}
