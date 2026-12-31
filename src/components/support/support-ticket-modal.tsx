"use client";

import * as React from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiError } from "@/lib/api/client";
import { createSupportTicket } from "@/lib/api/support";
import { toast } from "@/lib/toast";
import {
  SUPPORT_TICKET_CATEGORY_OPTIONS,
  type SupportTicket,
  type TicketCategory,
} from "@/types";

const SUBJECT_MAX = 160;
const DESCRIPTION_MAX = 10_000;
const URL_MAX = 2_048;

function requestId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `ticket-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function SupportTicketModal({
  open,
  onOpenChange,
  onCreated,
  initialCategory = "general-question",
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onCreated?: (ticket: SupportTicket) => void;
  initialCategory?: TicketCategory;
}) {
  const [category, setCategory] = React.useState<TicketCategory>(initialCategory);
  const [subject, setSubject] = React.useState("");
  const [appLink, setAppLink] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [clientRequestId, setClientRequestId] = React.useState(requestId);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setCategory(initialCategory);
    setSubject("");
    setAppLink("");
    setDescription("");
    setClientRequestId(requestId());
    setFieldErrors({});
    setSubmitting(false);
  }, [initialCategory, open]);

  const validate = () => {
    const errors: Record<string, string> = {};
    const trimmedSubject = subject.trim();
    const trimmedDescription = description.trim();
    const trimmedLink = appLink.trim();
    if (trimmedSubject.length < 3) errors.subject = "Enter at least 3 characters.";
    else if (trimmedSubject.length > SUBJECT_MAX) {
      errors.subject = `Use ${SUBJECT_MAX} characters or fewer.`;
    }
    if (trimmedDescription.length < 10) errors.description = "Enter at least 10 characters.";
    else if (trimmedDescription.length > DESCRIPTION_MAX) {
      errors.description = `Use ${DESCRIPTION_MAX.toLocaleString()} characters or fewer.`;
    }
    if (trimmedLink) {
      if (trimmedLink.length > URL_MAX) {
        errors.appLink = `Use ${URL_MAX.toLocaleString()} characters or fewer.`;
      } else {
        try {
          const url = new URL(trimmedLink);
          if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
            errors.appLink = "Enter a valid HTTP or HTTPS URL.";
          }
        } catch {
          errors.appLink = "Enter a valid HTTP or HTTPS URL.";
        }
      }
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const submit = async () => {
    if (submitting || !validate()) return;
    setSubmitting(true);
    try {
      const ticket = await createSupportTicket({
        subject: subject.trim(),
        appLink: appLink.trim() || undefined,
        description: description.trim(),
        category,
        clientRequestId,
      });
      toast({
        title: "Ticket submitted",
        description: `${ticket.ticketNumber} is now in your support queue.`,
        variant: "success",
      });
      onCreated?.(ticket);
      onOpenChange(false);
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFieldErrors(error.fields);
      toast({
        title: "Ticket wasn’t submitted",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-w-lg" hideClose={submitting}>
        <DialogHeader>
          <DialogTitle>Create a support ticket</DialogTitle>
          <DialogDescription>
            Tell us what&apos;s going on and we&apos;ll help you out.
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="ticket-category">Category</Label>
            <Select
              value={category}
              onValueChange={(value) => setCategory(value as TicketCategory)}
              disabled={submitting}
            >
              <SelectTrigger id="ticket-category" aria-invalid={Boolean(fieldErrors.category)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SUPPORT_TICKET_CATEGORY_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldErrors.category && (
              <p className="text-xs text-danger-text">{fieldErrors.category}</p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="ticket-subject">Subject</Label>
            <Input
              id="ticket-subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              maxLength={SUBJECT_MAX}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.subject)}
              aria-describedby={fieldErrors.subject ? "ticket-subject-error" : undefined}
            />
            {fieldErrors.subject && (
              <p id="ticket-subject-error" className="text-xs text-danger-text">
                {fieldErrors.subject}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="ticket-link">App link (optional)</Label>
            <Input
              id="ticket-link"
              type="url"
              value={appLink}
              onChange={(event) => setAppLink(event.target.value)}
              placeholder="https://your-app.sites.example.com"
              maxLength={URL_MAX}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.appLink)}
              aria-describedby={fieldErrors.appLink ? "ticket-link-error" : undefined}
            />
            {fieldErrors.appLink && (
              <p id="ticket-link-error" className="text-xs text-danger-text">
                {fieldErrors.appLink}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="ticket-desc">Description</Label>
            <Textarea
              id="ticket-desc"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={DESCRIPTION_MAX}
              disabled={submitting}
              className="min-h-28 resize-none"
              aria-invalid={Boolean(fieldErrors.description)}
              aria-describedby={fieldErrors.description ? "ticket-desc-error" : undefined}
            />
            {fieldErrors.description && (
              <p id="ticket-desc-error" className="text-xs text-danger-text">
                {fieldErrors.description}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Submit ticket
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
