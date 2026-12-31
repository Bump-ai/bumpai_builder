import { cn } from "@/lib/utils";

/** A marketing section with consistent vertical rhythm and a capped container. */
export function SiteSection({
  id,
  className,
  children,
}: {
  id?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className={cn("py-16 sm:py-20", className)}>
      <div className="mx-auto w-full max-w-7xl px-4 sm:px-6">{children}</div>
    </section>
  );
}

/** Centered section heading: eyebrow · title · subtitle. */
export function SectionHeading({
  eyebrow,
  title,
  subtitle,
  className,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  className?: string;
}) {
  return (
    <div className={cn("mx-auto flex max-w-2xl flex-col items-center gap-3 text-center", className)}>
      {eyebrow && <p className="text-xs font-semibold text-fg-subtle">{eyebrow}</p>}
      <h2 className="text-2xl font-semibold tracking-tight text-fg sm:text-3xl">{title}</h2>
      {subtitle && <p className="text-base text-fg-muted">{subtitle}</p>}
    </div>
  );
}
