import { UserRound, UserRoundPlus } from "lucide-react";
import { SignupChart, type SignupBucket } from "./signup-chart";

export function UserSignups({ days, onDaysChange, buckets, loading }: {
  days: number;
  onDaysChange: (days: number) => void;
  buckets?: SignupBucket[];
  loading?: boolean;
}) {
  return <section aria-label="Signups" className="overflow-hidden rounded-xl border border-line bg-surface-2">
    <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
      <h3 className="text-sm font-semibold">Signups</h3>
      <select aria-label="Signup period" value={days} onChange={event => onDaysChange(Number(event.target.value))}
        className="rounded-lg border border-line bg-surface-3 px-3 py-1.5 text-sm">
        {[7, 30, 90].map(value => <option key={value} value={value}>Last {value} days</option>)}
      </select>
    </div>
    <div className="px-4 pb-5">
      {loading ? <p role="status" className="py-12 text-sm text-fg-muted">Loading signups…</p>
        : buckets ? <SignupChart buckets={buckets} days={days} />
        : <p className="py-12 text-sm text-fg-muted">Signup totals are unavailable.</p>}
    </div>
  </section>;
}

export function NoAppUsers() {
  return <div className="flex flex-col items-center gap-2 py-10 text-center">
    <div aria-hidden className="relative mb-4 grid h-20 w-[72px] justify-items-center gap-1.5 rounded-2xl border border-line bg-surface-2 p-3 shadow-lg">
      <UserRound className="size-5 rounded-full bg-surface-3 p-1 text-fg-muted" />
      <div className="h-1.5 w-full rounded bg-surface-3" />
      <div className="h-1.5 w-full rounded bg-surface-3" />
      <UserRoundPlus className="absolute -bottom-1 -right-3 size-7 rounded-full border border-line bg-surface-3 p-1.5 text-fg-muted" />
    </div>
    <p className="text-sm font-semibold">No users yet</p>
    <p className="text-sm text-fg-muted">People who sign up to your app show up here.</p>
  </div>;
}
