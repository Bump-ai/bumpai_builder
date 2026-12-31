"use client";

import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ProfileCustomLink, ProfileSocialLinks } from "@/types";

const SOCIAL_FIELDS: Array<{ key: keyof ProfileSocialLinks; label: string; placeholder: string }> = [
  { key: "github", label: "GitHub", placeholder: "https://github.com/username" },
  { key: "x", label: "X", placeholder: "https://x.com/username" },
  { key: "linkedin", label: "LinkedIn", placeholder: "https://linkedin.com/in/username" },
  { key: "instagram", label: "Instagram", placeholder: "https://instagram.com/username" },
  { key: "youtube", label: "YouTube", placeholder: "https://youtube.com/@channel" },
];

interface SocialLinksEditorProps {
  socials: ProfileSocialLinks;
  customLinks: ProfileCustomLink[];
  disabled?: boolean;
  onSocialsChange: (value: ProfileSocialLinks) => void;
  onCustomLinksChange: (value: ProfileCustomLink[]) => void;
}

export function SocialLinksEditor({
  socials,
  customLinks,
  disabled,
  onSocialsChange,
  onCustomLinksChange,
}: SocialLinksEditorProps) {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        {SOCIAL_FIELDS.map((field) => (
          <div key={field.key} className="flex flex-col gap-2">
            <Label htmlFor={`social-${field.key}`}>{field.label}</Label>
            <Input
              id={`social-${field.key}`}
              type="url"
              value={socials[field.key] ?? ""}
              placeholder={field.placeholder}
              disabled={disabled}
              onChange={(event) => onSocialsChange({ ...socials, [field.key]: event.target.value })}
            />
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-fg">Custom links</p>
            <p className="text-xs text-fg-subtle">Add a portfolio, documentation, community, or any other public link.</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled || customLinks.length >= 8}
            onClick={() => onCustomLinksChange([...customLinks, { label: "", url: "" }])}
          >
            <Plus />
            Add link
          </Button>
        </div>

        {customLinks.map((link, index) => (
          <div key={index} className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)_auto] gap-2">
            <Input
              aria-label={`Custom link ${index + 1} label`}
              value={link.label}
              placeholder="Label"
              maxLength={40}
              disabled={disabled}
              onChange={(event) => {
                const next = [...customLinks];
                next[index] = { ...link, label: event.target.value };
                onCustomLinksChange(next);
              }}
            />
            <Input
              aria-label={`Custom link ${index + 1} URL`}
              type="url"
              value={link.url}
              placeholder="https://example.com"
              disabled={disabled}
              onChange={(event) => {
                const next = [...customLinks];
                next[index] = { ...link, url: event.target.value };
                onCustomLinksChange(next);
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove custom link ${index + 1}`}
              disabled={disabled}
              onClick={() => onCustomLinksChange(customLinks.filter((_, itemIndex) => itemIndex !== index))}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
