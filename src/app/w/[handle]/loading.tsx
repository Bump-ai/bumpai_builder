import { Spinner } from "@/components/ui/spinner";

/** Documented loading state (workspace-public.md — centered spinner while fetching). */
export default function Loading() {
  return (
    <div className="grid min-h-[100dvh] place-items-center bg-canvas">
      <Spinner className="size-6" />
    </div>
  );
}
