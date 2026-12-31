import {
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Database,
  MessageSquare,
  Webhook,
  type LucideIcon,
} from "lucide-react";

type RoadmapMilestone = {
  status: string;
  title: string;
  details: string;
  icon: LucideIcon;
  state: "available" | "priority" | "planned";
};

const MILESTONES: RoadmapMilestone[] = [
  {
    status: "Available now",
    title: "Build and publish",
    details: "Build apps, live preview, history, domains, BYOK, workspaces, and Stripe",
    icon: CreditCard,
    state: "available",
  },
  {
    status: "Next priority",
    title: "Supabase and app authentication",
    details: "Database, storage, roles, and secure login for the people using your app",
    icon: Database,
    state: "priority",
  },
  {
    status: "Following integrations",
    title: "Connected work",
    details: "Slack, Google Workspace, and GitHub",
    icon: MessageSquare,
    state: "planned",
  },
  {
    status: "Growing over time",
    title: "Broader ecosystem",
    details: "Email, messaging, Notion, HubSpot, Zapier, APIs, and webhooks",
    icon: Webhook,
    state: "planned",
  },
];

export function IntegrationRoadmapDiagram() {
  return (
    <section className="my-10" aria-labelledby="integration-roadmap-title">
      <p className="text-xs font-semibold tracking-[0.14em] text-brand-text uppercase">Integration roadmap</p>
      <h2 id="integration-roadmap-title" className="mt-1 text-xl font-semibold tracking-tight text-fg">
        From building today to fully connected products
      </h2>

      <div
        className="mt-7 grid grid-cols-[minmax(0,1fr)] items-start gap-0 md:grid-cols-[minmax(0,1fr)_42px_minmax(0,1fr)_42px_minmax(0,1fr)_42px_minmax(0,1fr)]"
        role="list"
        aria-label="Bump AI integration development sequence"
      >
        {MILESTONES.map((milestone, index) => (
          <div key={milestone.title} className="contents">
            <RoadmapMilestone milestone={milestone} />
            {index < MILESTONES.length - 1 && <RoadmapArrow />}
          </div>
        ))}
      </div>

    </section>
  );
}

function RoadmapMilestone({ milestone }: { milestone: RoadmapMilestone }) {
  const Icon = milestone.icon;
  const isAvailable = milestone.state === "available";
  const isPriority = milestone.state === "priority";

  return (
    <div className="flex items-start gap-3 py-2 md:flex-col md:items-center md:px-1 md:text-center" role="listitem">
      <div className="relative shrink-0">
        <span
          className={
            isPriority
              ? "grid size-12 place-items-center rounded-full bg-brand text-brand-fg shadow-[0_0_0_6px_hsl(var(--brand)/0.12)]"
              : isAvailable
                ? "grid size-12 place-items-center rounded-full border border-success/40 bg-success/10 text-success"
                : "grid size-12 place-items-center rounded-full border border-line-strong bg-surface-2 text-fg-muted"
          }
        >
          <Icon className="size-5" aria-hidden="true" />
        </span>
        {isAvailable && (
          <CheckCircle2
            className="absolute -right-1 -bottom-1 size-5 rounded-full bg-canvas text-success"
            aria-hidden="true"
          />
        )}
      </div>

      <div>
        <p className={isPriority ? "text-xs font-semibold text-brand-text" : "text-xs font-semibold text-fg-subtle"}>
          {milestone.status}
        </p>
        <h3 className="mt-1 text-sm font-semibold leading-snug text-fg">{milestone.title}</h3>
        <p className="mt-1 text-xs leading-relaxed text-fg-muted">{milestone.details}</p>
      </div>
    </div>
  );
}

function RoadmapArrow() {
  return (
    <div className="flex h-10 items-center pl-5 text-line-strong md:h-12 md:pl-0" aria-hidden="true">
      <div className="flex h-full flex-col items-center md:h-auto md:w-full md:flex-row">
        <span className="w-px flex-1 bg-line-strong md:h-px md:w-auto" />
        <ArrowDown className="-mt-1 size-4 shrink-0 md:hidden" />
        <ArrowRight className="-ml-1 hidden size-4 shrink-0 md:block" />
      </div>
    </div>
  );
}
