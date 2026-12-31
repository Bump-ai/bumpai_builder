"use client";

import * as React from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { submitContactMessage } from "@/lib/api/content";

type FormData = { name: string; email: string; subject: string; message: string };

const EMPTY: FormData = { name: "", email: "", subject: "", message: "" };

/** Contact form (docs/pages/website/contact.md). Client-side validation + submit. */
export function ContactForm() {
  const [data, setData] = React.useState<FormData>(EMPTY);
  const [submitting, setSubmitting] = React.useState(false);
  const [submitted, setSubmitted] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const isValid = data.name.trim() && data.email.trim() && data.message.trim();

  const update = (key: keyof FormData) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setData((prev) => ({ ...prev, [key]: e.target.value }));

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await submitContactMessage(data);
      setSubmitted(true);
      setData(EMPTY);
    } catch {
      setError("Failed to send message. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-line bg-surface-1 p-8 text-center shadow-card">
        <span className="grid size-11 place-items-center rounded-full bg-brand-soft text-brand-text">
          <CheckCircle2 className="size-6" />
        </span>
        <p className="text-base font-semibold text-fg">Message sent</p>
        <p className="text-sm text-fg-muted">Your message has been sent.</p>
        <Button variant="secondary" onClick={() => setSubmitted(false)}>
          Send another message
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5 rounded-lg border border-line bg-surface-1 p-6 shadow-card">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="name">Your name</Label>
          <Input id="name" value={data.name} onChange={update("name")} required disabled={submitting} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="email">Your email</Label>
          <Input id="email" type="email" value={data.email} onChange={update("email")} required disabled={submitting} />
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="subject">Subject</Label>
        <Input id="subject" value={data.subject} onChange={update("subject")} disabled={submitting} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="message">Your message</Label>
        <Textarea id="message" value={data.message} onChange={update("message")} required disabled={submitting} className="min-h-32 resize-none" />
      </div>

      {error && <p className="text-sm text-danger-text">{error}</p>}

      <Button type="submit" disabled={!isValid || submitting} loading={submitting} className="self-start">
        {submitting ? "Sending…" : "Send message"}
      </Button>
    </form>
  );
}
