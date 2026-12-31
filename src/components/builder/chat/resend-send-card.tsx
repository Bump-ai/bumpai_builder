"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import { ResendIcon } from "../connectors/resend-connection";
interface Decision {
  status: string;
  message?: { from: string; to: string; subject: string; text: string };
  receipt?: string;
}
export function ResendSendCard({
  projectId,
  id,
  disabled,
  onContinue,
}: {
  projectId: string;
  id: string;
  disabled?: boolean;
  onContinue: (prompt: string) => void;
}) {
  const path = "/api/projects/" + projectId + "/resend/requests/" + id;
  const [state, setState] = useState<Decision>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void apiClient.get<Decision>(path, { signal: controller.signal }).then(
      (s) => {
        if (!controller.signal.aborted) setState(s);
      },
      (e) => {
        if (!controller.signal.aborted) setError(e.message);
      },
    );
    return () => controller.abort();
  }, [path]);
  async function decide(decision: "send" | "skip") {
    setBusy(true);
    setError("");
    try {
      const result = await apiClient.post<Decision>(path, { decision });
      setState(result);
      if (result.status === "accepted")
        onContinue(
          "Resend accepted the approved email. Continue the previous request without sending it again.",
        );
    } catch (e) {
      setError((e as Error).message);
      await apiClient.get<Decision>(path).then(setState, () => {});
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface-2 p-4 text-sm">
      <h3 className="flex items-center gap-2 font-semibold">
        <ResendIcon />
        Send email with Resend
      </h3>
      {state?.message && (
        <>
          <dl>
            <dt>From</dt>
            <dd>{state.message.from}</dd>
            <dt>To</dt>
            <dd>{state.message.to}</dd>
            <dt>Subject</dt>
            <dd>{state.message.subject}</dd>
          </dl>
          <p className="max-h-52 overflow-y-auto whitespace-pre-wrap">{state.message.text}</p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {state?.status === "pending" ? (
        <div className="flex gap-2">
          <Button disabled={disabled || busy} onClick={() => void decide("send")}>
            Send email
          </Button>
          <Button variant="ghost" disabled={disabled || busy} onClick={() => void decide("skip")}>
            Skip
          </Button>
        </div>
      ) : (
        <p role="status">
          {state?.status === "accepted"
            ? "Accepted by Resend"
            : state?.status === "unconfirmed"
              ? "Send unconfirmed. Check Resend logs before retrying."
              : state?.status || "Loading…"}
        </p>
      )}
    </section>
  );
}
