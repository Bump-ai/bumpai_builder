"use client";

import { useId, useState, type ReactNode } from "react";
import { BadgeCheck, ChevronDown, Database, KeyRound, ShieldCheck, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const content = {
  auth: {
    icon: Users,
    color: "from-fuchsia-400 via-pink-500 to-rose-600",
    title: "Add user accounts",
    description: "Let people sign up and sign in, with an account for each person.",
    features: [
      { icon: KeyRound, text: "Sign in with supported login methods" },
      { icon: Users, text: "See who signed up" },
      { icon: ShieldCheck, text: "Protect private pages and account data" },
    ],
    details: [
      { label: "Under the hood", text: "Bump adds sign-in screens and connects them to your app’s authentication." },
      { label: "Your data", text: "View accounts and manage access from this project’s Users panel." },
    ],
  },
  data: {
    icon: Database,
    color: "from-fuchsia-400 via-blue-500 to-sky-300",
    title: "Save your app's data",
    description: "Enable Bump AI Database to store orders, posts, reservations, and other app data.",
    features: [
      { icon: Database, text: "Everything your app saves, in one place" },
      { icon: BadgeCheck, text: "Browse and edit records yourself" },
      { icon: ShieldCheck, text: "Control who can see each record" },
    ],
    details: [
      { label: "Under the hood", text: "A managed PostgreSQL database for this project." },
      { label: "Your data", text: "Use Database to manage your tables and export your data." },
    ],
  },
};

export function CapabilityEnable({ capability, onEnable, disabledReason, busy, children }: {
  capability: keyof typeof content;
  onEnable: () => void;
  disabledReason?: string | null;
  busy?: boolean;
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const titleId = useId();
  const { icon: Icon, color, title, description, features, details } = content[capability];
  return (
    <section aria-labelledby={titleId} className="h-full overflow-auto px-4 pb-12 pt-12 sm:pt-16">
      <div className="mx-auto flex max-w-[320px] flex-col items-center text-center">
        <span className={cn("grid size-12 place-items-center rounded-xl bg-gradient-to-br text-white shadow-sm", color)}>
          <Icon className="size-7" aria-hidden />
        </span>
        <h2 id={titleId} className="mt-5 text-2xl font-semibold tracking-tight">{title}</h2>
        <p className="mt-2 text-sm leading-5 text-fg-muted">{description}</p>
        <Button size="sm" className="mt-6 w-full rounded-lg" onClick={onEnable} loading={busy} disabled={Boolean(disabledReason)}>
          Enable
        </Button>
        {disabledReason && <p className="mt-2 text-xs text-fg-muted">{disabledReason}</p>}
        <Button variant="ghost" size="sm" className="mt-1 font-normal" aria-expanded={expanded}
          aria-controls={detailsId} onClick={() => setExpanded(value => !value)}>
          See more details <ChevronDown className={cn("!size-3 transition-transform", expanded && "rotate-180")} aria-hidden />
        </Button>
        <div id={detailsId} hidden={!expanded} className="mt-3 w-full space-y-4 text-left">
          <ul className="space-y-2.5 rounded-xl bg-canvas p-4 text-sm">
            {features.map(({ icon: FeatureIcon, text }) => <li key={text} className="flex items-start gap-3">
              <FeatureIcon className="mt-0.5 size-3.5 shrink-0 text-fg-muted" aria-hidden /><span>{text}</span>
            </li>)}
          </ul>
          <dl className="space-y-4">
            {details.map(({ label, text }) => <div key={label}>
              <dt className="text-xs font-semibold uppercase text-fg-muted">{label}</dt>
              <dd className="mt-1.5 text-sm leading-5">{text}</dd>
            </div>)}
          </dl>
        </div>
        {children && <div className="mt-4 w-full space-y-3 text-left">{children}</div>}
      </div>
    </section>
  );
}
