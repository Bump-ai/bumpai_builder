import type { FeatureCard } from "@/types";
import { SiteSection, SectionHeading } from "@/components/site/site-section";
import { FeatureIcon } from "@/components/site/feature-icon";

/** Integrations/capabilities grid (docs: IntegrationsSection). */
export function Integrations({
  title,
  subtitle,
  footer,
  cards,
}: {
  title: string;
  subtitle?: string;
  footer: string;
  cards: FeatureCard[];
}) {
  if (cards.length === 0) return null;
  return (
    <SiteSection className="bg-surface-1/40">
      <SectionHeading title={title} subtitle={subtitle} />
      <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((card) => (
          <div
            key={card.title}
            className="flex items-center gap-3 rounded-lg border border-line bg-surface-1 p-5 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover"
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-md border border-line bg-surface-2 text-fg [&_svg]:size-[18px]">
              <FeatureIcon name={card.icon} />
            </span>
            <div className="flex flex-col">
              <p className="text-sm font-semibold text-fg">{card.title}</p>
              {card.description && <p className="text-xs text-fg-muted">{card.description}</p>}
            </div>
          </div>
        ))}
      </div>
      {footer && <p className="mt-8 text-center text-sm text-fg-subtle">{footer}</p>}
    </SiteSection>
  );
}
