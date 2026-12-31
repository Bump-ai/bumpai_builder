"use client";

import * as React from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card } from "@/components/ui/card";
import { submitFaqQuestion } from "@/lib/api/docs";
import { toast } from "@/lib/toast";

const CATEGORIES = ["General", "Technical", "Billing", "Support"];

/** Submit a question (docs: FaqSubmissionForm). */
export function FaqSubmissionForm() {
  const [question, setQuestion] = React.useState("");
  const [category, setCategory] = React.useState("General");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!question.trim()) {
      setError(true);
      return;
    }
    setError(false);
    setSubmitting(true);
    const sent = await submitFaqQuestion({ question: question.trim(), category });
    setSubmitting(false);
    if (sent) {
      toast({ title: "Question submitted", description: "Thanks. We'll take a look.", variant: "success" });
      setQuestion("");
    } else {
      toast({ title: "Not available yet", description: "Connect the Bump AI backend to submit questions." });
    }
  };

  return (
    <Card padding="lg" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold text-fg">Can&apos;t find an answer?</h2>
        <p className="text-sm text-fg-muted">Submit a question and we&apos;ll add it to the FAQ.</p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="faq-question">Your question</Label>
          <Textarea
            id="faq-question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            className="min-h-24 resize-none"
            aria-invalid={error}
            disabled={submitting}
          />
          {error && <p className="text-xs text-danger-text">Question cannot be empty.</p>}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="faq-category">Category</Label>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger id="faq-category" className="sm:max-w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" loading={submitting} disabled={submitting} className="self-start">
          {!submitting && <Send />}
          Submit question
        </Button>
      </form>
    </Card>
  );
}
