import { cn } from "@/lib/utils";

/** A settings section card — one consistent container per group (design_system §9). */
export function SettingsSection({
  title,
  description,
  children,
  className,
}: {
  title?: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg border border-line bg-surface-1 shadow-card", className)}>
      {(title || description) && (
        <header className="flex flex-col gap-1 border-b border-line px-5 py-4 sm:px-6">
          {title && <h2 className="text-base font-semibold text-fg">{title}</h2>}
          {description && <p className="text-sm text-fg-muted">{description}</p>}
        </header>
      )}
      <div className="px-5 py-5 sm:px-6">{children}</div>
    </section>
  );
}

/** A label + description on the left, a control on the right. */
export function SettingRow({
  label,
  description,
  control,
  className,
}: {
  label: string;
  description?: string;
  control: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-4 py-4 first:pt-0 last:pb-0", className)}>
      <div className="flex flex-col gap-0.5">
        <p className="text-sm font-medium text-fg">{label}</p>
        {description && <p className="text-sm leading-relaxed text-fg-muted">{description}</p>}
      </div>
      <div className="flex shrink-0 items-center">{control}</div>
    </div>
  );
}

/** Right-aligned form footer holding the primary Save action (Save at the bottom). */
export function SettingsFooter({ children }: { children: React.ReactNode }) {
  return <div className="mt-8 flex items-center justify-end gap-3">{children}</div>;
}
