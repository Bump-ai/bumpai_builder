"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { apiClient } from "@/lib/api/client";

type Project = { id: string; name: string; own: boolean };

export function GitHubLinkedProjects({ accountId, workspaceId, kind }: {
  accountId: string; workspaceId: string; kind: "git" | "api";
}) {
  const [projects, setProjects] = useState<Project[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setProjects(undefined); setError("");
    void apiClient.get<{ projects: Project[] }>(`/api/integrations/github/${kind}/accounts/${accountId}/projects?workspaceId=${workspaceId}`)
      .then(value => { if (current) setProjects(value.projects); }, reason => { if (current) setError(reason.message); });
    return () => { current = false; };
  }, [accountId, workspaceId, kind]);
  if (error) return <p role="alert" className="text-sm text-fg-muted">{error}</p>;
  if (!projects) return <p className="text-sm text-fg-muted">Loading linked projects…</p>;
  return <div className="overflow-hidden rounded-xl border border-line">
    <table className="w-full text-left text-sm">
      <thead className="bg-surface-2 text-xs text-fg-muted"><tr><th className="p-3 font-medium">Project name</th><th className="p-3 font-medium">Access</th></tr></thead>
      <tbody>{projects.map(project => <tr key={project.id} className="border-t border-line">
        <td className="p-3"><Link className="inline-flex items-center gap-2 font-medium hover:underline" href={`/projects/${project.id}/builder?view=${kind === "git" ? "git" : "connectors"}`}>{project.name}<ArrowUpRight className="size-3.5" /></Link></td>
        <td className="p-3 text-xs text-fg-muted">{project.own ? "Owner" : "Shared project"}</td>
      </tr>)}</tbody>
    </table>
    {!projects.length && <p className="p-6 text-center text-sm text-fg-muted">No linked projects you can access.</p>}
  </div>;
}
