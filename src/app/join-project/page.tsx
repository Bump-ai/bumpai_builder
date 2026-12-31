import { Suspense } from "react";
import type { Metadata } from "next";
import { JoinView } from "@/components/join/join-view";

export const metadata: Metadata = { title: "Join project" };

export default function JoinProjectPage() {
  return (
    <Suspense fallback={null}>
      <JoinView kind="project" />
    </Suspense>
  );
}
