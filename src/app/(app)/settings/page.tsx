import { redirect } from "next/navigation";

/** /settings redirects to the workspace settings landing (docs: settings-index.md). */
export default function SettingsIndexPage() {
  redirect("/settings/workspace");
}
