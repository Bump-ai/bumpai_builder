import type { FeatureCard } from "@/types";
import { SiteSection } from "@/components/site/site-section";
import { FeatureIcon } from "@/components/site/feature-icon";

/**
 * Benefits strip (docs: BenefitsSection) — documented card titles + icons.
 * The section heading is content-driven (not documented as fixed copy), so it
 * is omitted rather than invented.
 */
export function Benefits({ items }: { items: FeatureCard[] }) {
  if (items.length === 0) return null;
  return (
    <SiteSection>
      <div className="grid gap-4 sm:grid-cols-3">
        {items.map((item) => (
          <div
            key={item.title}
            className="flex flex-col items-center gap-3 rounded-lg border border-line bg-surface-1 p-6 text-center shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover"
          >
            <span className="grid size-11 place-items-center rounded-md border border-line bg-surface-2 text-fg [&_svg]:size-5">
              <FeatureIcon name={item.icon} />
            </span>
            <p className="text-base font-semibold text-fg">{item.title}</p>
            {item.description && <p className="text-sm text-fg-muted">{item.description}</p>}
          </div>
        ))}
      </div>
    </SiteSection>
  );
}
