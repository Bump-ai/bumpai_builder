import type { Metadata } from "next";
import { MyTicketsView } from "@/components/support/my-tickets-view";

export const metadata: Metadata = { title: "My Tickets" };

export default function MyTicketsPage() {
  return <MyTicketsView />;
}
