import { ChartNoAxesColumnIncreasing, Code2, Database, KeyRound, Layers, ShieldCheck, ShoppingBag } from "lucide-react";
import s from "./landing.module.css";

const symbols = {
  key: KeyRound,
  platform: Layers,
  provider: KeyRound,
  editor: Code2,
  shop: ShoppingBag,
  database: Database,
  security: ShieldCheck,
  analytics: ChartNoAxesColumnIncreasing,
} as const;

export function FeatureMark({ name }: { name: keyof typeof symbols }) {
  const Icon = symbols[name];
  return (
    <span className={s.symbol} aria-hidden="true">
      <Icon strokeWidth={1.7} />
    </span>
  );
}
