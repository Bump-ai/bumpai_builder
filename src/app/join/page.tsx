import { Suspense } from "react";
import type { Metadata } from "next";
import { JoinView } from "@/components/join/join-view";

export const metadata: Metadata = { title: "Join workspace" };

export default function JoinPage() {
  return (
    <Suspense fallback={null}>
      <JoinView kind="workspace" />
    </Suspense>
  );
}
