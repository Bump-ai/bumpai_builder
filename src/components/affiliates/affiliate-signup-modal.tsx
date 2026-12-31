"use client";

import * as React from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { submitAffiliateApplication } from "@/lib/api/support";
import { toast } from "@/lib/toast";

const URL_RE = /^https?:\/\/.+\..+/i;

/** Affiliate application (docs: AffiliateSignupModal). */
export function AffiliateSignupModal({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [websiteUrl, setWebsiteUrl] = React.useState("");
  const [socialMediaUrl, setSocialMediaUrl] = React.useState("");
  const [shortBio, setShortBio] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setWebsiteUrl("");
      setSocialMediaUrl("");
      setShortBio("");
    }
  }, [open]);

  const websiteValid = URL_RE.test(websiteUrl.trim());
  const socialValid = !socialMediaUrl.trim() || URL_RE.test(socialMediaUrl.trim());
  const valid = websiteValid && socialValid && shortBio.trim();

  const submit = async () => {
    if (!valid || submitting) return;
    setSubmitting(true);
    const sent = await submitAffiliateApplication({
      websiteUrl: websiteUrl.trim(),
      socialMediaUrl: socialMediaUrl.trim() || undefined,
      shortBio: shortBio.trim(),
    });
    setSubmitting(false);
    if (sent) {
      toast({ title: "Application submitted", description: "We'll review it and be in touch.", variant: "success" });
      onOpenChange(false);
    } else {
      toast({ title: "Not available yet", description: "Connect the Bump AI backend to apply to the affiliate program." });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Apply to the affiliate program</DialogTitle>
          <DialogDescription>Tell us a little about you and how you&apos;ll share Bump AI.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="aff-website">Website URL</Label>
            <Input
              id="aff-website"
              type="url"
              value={websiteUrl}
              onChange={(e) => setWebsiteUrl(e.target.value)}
              placeholder="https://yoursite.com"
              disabled={submitting}
              aria-invalid={websiteUrl.trim() !== "" && !websiteValid}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="aff-social">Social media URL (optional)</Label>
            <Input
              id="aff-social"
              type="url"
              value={socialMediaUrl}
              onChange={(e) => setSocialMediaUrl(e.target.value)}
              placeholder="https://x.com/you"
              disabled={submitting}
              aria-invalid={socialMediaUrl.trim() !== "" && !socialValid}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="aff-bio">Short bio</Label>
            <Textarea
              id="aff-bio"
              value={shortBio}
              onChange={(e) => setShortBio(e.target.value)}
              placeholder="How will you promote Bump AI?"
              className="min-h-24 resize-none"
              disabled={submitting}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!valid || submitting} loading={submitting}>
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
