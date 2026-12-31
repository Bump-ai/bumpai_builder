import {
  Circle,
  Clock,
  Code2,
  Database,
  DollarSign,
  Download,
  Heart,
  Infinity as InfinityIcon,
  LayoutGrid,
  Lock,
  ShieldCheck,
  TrendingUp,
  Users,
  type LucideIcon,
} from "lucide-react";

/**
 * Maps documented content icon keys to lucide icons — the design system uses
 * lucide only (design_system §20). Unknown keys fall back to a neutral glyph.
 */
const ICONS: Record<string, LucideIcon> = {
  clock: Clock,
  dollar: DollarSign,
  infinity: InfinityIcon,
  lock: Lock,
  layout: LayoutGrid,
  database: Database,
  shield: ShieldCheck,
  code: Code2,
  "trending-up": TrendingUp,
  download: Download,
  users: Users,
  heart: Heart,
};

export function FeatureIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICONS[name] ?? Circle;
  return <Icon className={className} aria-hidden />;
}
