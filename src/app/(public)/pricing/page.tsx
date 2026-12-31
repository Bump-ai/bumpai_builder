import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { PublicPricingPlans } from "@/components/site/public-pricing-plans";

export const metadata: Metadata = { alternates: publicCanonical("/pricing"), title: "Pricing" };

export default function PricingPage() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 sm:py-24">
      <header className="mx-auto max-w-3xl text-center">
        <p className="text-sm font-semibold tracking-[0.14em] text-brand-text uppercase">Pricing</p>
        <h1 className="mt-4 text-[clamp(2.5rem,6vw,4.5rem)] leading-none font-semibold tracking-[-0.05em] text-fg">
          Start free. Scale when the work grows.
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-base leading-7 text-fg-muted sm:text-lg">
          Compare every public plan before you sign in. Subscription changes are available from your billing settings after you create an account.
        </p>
      </header>

      <PublicPricingPlans />

      <p className="mx-auto mt-10 max-w-3xl text-center text-sm leading-6 text-fg-subtle">
        Paid plans include optional BYOK. When you use your own provider key, model usage is billed directly by that provider without an additional Bump AI model-usage charge.
      </p>
    </div>
  );
}
