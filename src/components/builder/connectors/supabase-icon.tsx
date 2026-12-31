import Image from "next/image";
import { cn } from "@/lib/utils";

export function SupabaseIcon({ active, className }: { active?: boolean; className?: string }) {
  return <span aria-hidden="true" className={cn("relative grid size-9 shrink-0 place-items-center rounded-lg bg-emerald-950/60", className)}>
    <Image src="/supabase-icon.svg" alt="" width={19} height={20} className="h-5 w-auto" />
    {active && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border border-surface-1 bg-emerald-500" />}
  </span>;
}
