import { BookOpen, ChartNoAxesCombined, CircleCheck, CircleHelp, CirclePlay, CreditCard, Database, Globe, KeyRound, LayoutDashboard, Lightbulb, MessageSquare, PanelsTopLeft, Store, UserRound, UsersRound } from "lucide-react";
import { LogoMark } from "@/components/brand/logo";

const icons = { book: BookOpen, chart: ChartNoAxesCombined, check: CircleCheck, help: CircleHelp, credit: CreditCard, database: Database, globe: Globe, key: KeyRound, layout: LayoutDashboard, lightbulb: Lightbulb, message: MessageSquare, panels: PanelsTopLeft, play: CirclePlay, store: Store, user: UserRound, users: UsersRound };

export function DocsIcon({ name, className }: { name?: string; className?: string }) {
  if (name === "fist") return <LogoMark size="sm" className={`size-[18px] ${className ?? ""}`} />;
  const Icon = icons[name as keyof typeof icons] ?? BookOpen;
  return <Icon aria-hidden="true" className={className} size={18} strokeWidth={1.65} />;
}
