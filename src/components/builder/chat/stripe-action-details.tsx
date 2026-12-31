import { CircleHelp } from "lucide-react";
import { stripeProductDocs, type StripeDetailField } from "@/lib/builder/stripe-payments";

export function StripeProductHelp() {
  return <a href={stripeProductDocs} target="_blank" rel="noreferrer" aria-label="Stripe product and price documentation" title="Stripe product and price documentation">
    <CircleHelp className="size-3.5 text-fg-muted" />
  </a>;
}

export function StripeActionDetails({ fields }: { fields: StripeDetailField[] }) {
  return <dl className="space-y-2.5 text-sm">{fields.map(({ label, value }) => <div key={label}>
    <dt className="text-fg-muted">{label}</dt><dd className="mt-0.5 break-words font-medium text-fg">{value}</dd>
  </div>)}</dl>;
}
