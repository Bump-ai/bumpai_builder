import { cn } from "@/lib/utils";

type Width = "prose" | "app" | "wide" | "full";

const widthClass: Record<Width, string> = {
  prose: "max-w-2xl",
  app: "max-w-4xl",
  wide: "max-w-7xl",
  full: "max-w-none",
};

/**
 * Standard page content wrapper (design_system §4.1). Picks one content width
 * per surface and never varies it; consistent page gutter and vertical rhythm.
 */
export function PageContainer({
  width = "wide",
  className,
  children,
}: {
  width?: Width;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("mx-auto w-full px-4 pb-16 pt-8 sm:px-6 sm:pt-12", widthClass[width], className)}>
      {children}
    </div>
  );
}

/** Page header: title + optional description and trailing actions. */
export function PageHeading({
  title,
  description,
  actions,
  className,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-fg sm:text-3xl">{title}</h1>
        {description && <p className="text-sm text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
