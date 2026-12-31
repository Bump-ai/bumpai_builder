import Link from "next/link";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ENTERPRISE_PLAN } from "@/lib/content/site-content";

/** Enterprise panel — documented hard-coded copy (docs: Pricing page). */
export function EnterprisePanel() {
  return (
    <div className="flex flex-col items-start gap-5 rounded-xl border border-line bg-surface-1 p-6 shadow-card sm:flex-row sm:items-center sm:justify-between sm:p-8">
      <div className="flex flex-col gap-3">
        <p className="text-lg font-semibold text-fg">{ENTERPRISE_PLAN.name}</p>
        <ul className="flex flex-col gap-2 sm:flex-row sm:gap-6">
          {ENTERPRISE_PLAN.features.map((feature) => (
            <li key={feature} className="flex items-center gap-2 text-sm text-fg-muted">
              <Check className="size-4 text-brand" />
              {feature}
            </li>
          ))}
        </ul>
      </div>
      <Button asChild size="lg" variant="secondary">
        <Link href="/contact">{ENTERPRISE_PLAN.cta}</Link>
      </Button>
    </div>
  );
}
