"use client";

import * as React from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { RoadmapItem, RoadmapStatus } from "@/types";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";

const STATUS_LABEL: Record<RoadmapStatus, string> = {
  planned: "Planned",
  "in-progress": "In progress",
  completed: "Completed",
};

/** Public roadmap board grouped by month (docs: RoadmapSection). */
export function RoadmapBoard({ items }: { items: RoadmapItem[] }) {
  const [votes, setVotes] = React.useState<Record<string, { up: number; down: number }>>({});

  const months = React.useMemo(() => {
    const map = new Map<string, RoadmapItem[]>();
    for (const item of items) {
      const list = map.get(item.month) ?? [];
      list.push(item);
      map.set(item.month, list);
    }
    return Array.from(map.entries());
  }, [items]);

  if (items.length === 0) return null;

  const vote = (item: RoadmapItem, dir: "up" | "down") =>
    setVotes((prev) => {
      const current = prev[item.id] ?? { up: item.upvotes, down: item.downvotes };
      return { ...prev, [item.id]: { ...current, [dir]: current[dir] + 1 } };
    });

  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {months.map(([month, monthItems]) => (
        <div key={month} className="flex flex-col gap-4">
          <p className="text-sm font-semibold text-fg">{month}</p>
          {monthItems.map((item) => {
            const v = votes[item.id] ?? { up: item.upvotes, down: item.downvotes };
            return (
              <div
                key={item.id}
                className="flex flex-col gap-3 rounded-lg border border-line bg-surface-1 p-5 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover"
              >
                <Tag>{STATUS_LABEL[item.status]}</Tag>
                <p className="text-sm font-semibold text-fg">{item.title}</p>
                <p className="text-sm text-fg-muted">{item.description}</p>
                <div className="flex items-center gap-2">
                  <VoteButton icon="up" count={v.up} onClick={() => vote(item, "up")} />
                  <VoteButton icon="down" count={v.down} onClick={() => vote(item, "down")} />
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function VoteButton({ icon, count, onClick }: { icon: "up" | "down"; count: number; onClick: () => void }) {
  const Icon = icon === "up" ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors",
        "hover:border-line-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
      )}
    >
      <Icon className="size-3.5" />
      <span className="tabular">{count}</span>
    </button>
  );
}
