"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { joinProject, joinWorkspace, type JoinResult } from "@/lib/api/join";

type Status = "validating" | "success" | "error";

const COPY = {
  workspace: {
    validatingBody: "Please wait while we set up your workspace access...",
    successTitle: "Welcome aboard!",
    successBody: "You've successfully joined the workspace. Redirecting to your dashboard...",
  },
  project: {
    validatingBody: "Please wait while we set up your project access...",
    successTitle: "Welcome!",
    successBody: null, // built from projectName
  },
} as const;

/** Invitation acceptance card (docs/pages/web-app/join.md, join-project.md). */
export function JoinView({ kind }: { kind: "workspace" | "project" }) {
  const router = useRouter();
  const params = useSearchParams();
  const token = params?.get("token") ?? null;
  const [status, setStatus] = React.useState<Status>("validating");
  const [message, setMessage] = React.useState("");
  const [projectName, setProjectName] = React.useState<string | null>(null);
  const ran = React.useRef(false);

  React.useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    if (!token) {
      setStatus("error");
      setMessage("Invalid invitation link. No token provided.");
      return;
    }

    const run = kind === "workspace" ? joinWorkspace : joinProject;
    void run(token).then((res: JoinResult) => {
      if (res.ok) {
        setStatus("success");
        if (kind === "project") {
          setProjectName(res.projectName ?? null);
          const dest = res.projectId ? `/projects/${res.projectId}/builder` : "/projects";
          setTimeout(() => router.push(dest), 1500);
        } else {
          window.dispatchEvent(new Event("refreshWorkspaces"));
          setTimeout(() => router.push("/dashboard"), 1500);
        }
      } else {
        setStatus("error");
        setMessage(
          res.unavailable
            ? "This invitation can’t be verified right now. Connect the Bump AI backend to accept invitations."
            : res.message || "Invitation Failed",
        );
      }
    });
  }, [kind, token, router]);

  const copy = COPY[kind];

  return (
    <div className="grid min-h-[100dvh] place-items-center bg-canvas px-4">
      <div className="w-full max-w-md animate-[fade-in_0.2s] rounded-xl border border-line bg-surface-1 p-8 text-center shadow-card sm:p-10">
        {status === "validating" && (
          <>
            <StatusIcon tone="brand">
              <Loader2 className="size-6 animate-spin" />
            </StatusIcon>
            <h1 className="mt-4 text-lg font-semibold text-fg">Accepting Invitation</h1>
            <p className="mt-2 text-sm text-fg-muted">{copy.validatingBody}</p>
          </>
        )}

        {status === "success" && (
          <>
            <StatusIcon tone="brand">
              <CheckCircle2 className="size-6" />
            </StatusIcon>
            <h1 className="mt-4 text-lg font-semibold text-fg">{copy.successTitle}</h1>
            <p className="mt-2 text-sm text-fg-muted">
              {kind === "project" ? (
                <>
                  You now have access to <span className="font-semibold text-fg">{projectName ?? "the project"}</span>. Opening the
                  builder...
                </>
              ) : (
                copy.successBody
              )}
            </p>
          </>
        )}

        {status === "error" && (
          <>
            <StatusIcon tone="danger">
              <AlertCircle className="size-6" />
            </StatusIcon>
            <h1 className="mt-4 text-lg font-semibold text-fg">Invitation Failed</h1>
            <p className="mt-2 text-sm text-fg-muted">{message}</p>
            <Button className="mt-6" onClick={() => router.push("/dashboard")}>
              Go to Dashboard
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function StatusIcon({ tone, children }: { tone: "brand" | "danger"; children: React.ReactNode }) {
  return (
    <span
      className={
        tone === "brand"
          ? "mx-auto grid size-12 place-items-center rounded-full bg-brand-soft text-brand-text"
          : "mx-auto grid size-12 place-items-center rounded-full bg-danger-soft text-danger-text"
      }
    >
      {children}
    </span>
  );
}
