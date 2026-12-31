import type { SupabaseProjectState } from "@/types/supabase";

/** Missing hosted setup starts a frontend; an unhealthy existing backend needs attention. */
export function initialBackendAction(state: SupabaseProjectState): "build" | "connect" {
  if (state.connection && state.status === "connected") return "build";
  if (state.connection || state.status === "unavailable") return "connect";
  return "build";
}
