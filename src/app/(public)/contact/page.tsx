import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { Mail, Phone } from "lucide-react";
import { getContactContent } from "@/lib/api/content";
import { ContactForm } from "@/components/site/contact-form";
import { CONTACT_INFO } from "@/lib/content/site-content";

export const metadata: Metadata = { alternates: publicCanonical("/contact"), title: "Contact" };

export default async function ContactPage() {
  const contact = await getContactContent();
  const hasInfo = Boolean(contact.email || contact.phone);

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-16 sm:px-6 sm:py-20">
      <header className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
          {contact.hero.title || "Contact"}
        </h1>
        {contact.hero.subtitle && <p className="max-w-2xl text-base text-fg-muted">{contact.hero.subtitle}</p>}
      </header>

      <div className={`mt-12 grid gap-8 ${hasInfo ? "md:grid-cols-2" : ""}`}>
        <ContactForm />

        {hasInfo && (
          <div className="flex flex-col gap-4">
            <p className="text-sm font-semibold text-fg">Other ways to reach us</p>
            {contact.email && (
              <a
                href={`mailto:${contact.email}`}
                className="flex items-start gap-3 rounded-lg border border-line bg-surface-1 p-5 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              >
                <span className="grid size-10 place-items-center rounded-md border border-line bg-surface-2 text-fg-muted">
                  <Mail className="size-[18px]" />
                </span>
                <span className="flex flex-col">
                  <span className="text-sm font-medium text-fg">{contact.email}</span>
                  <span className="text-xs text-fg-subtle">{CONTACT_INFO.emailSubtitle}</span>
                </span>
              </a>
            )}
            {contact.phone && (
              <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-1 p-5 shadow-card">
                <span className="grid size-10 place-items-center rounded-md border border-line bg-surface-2 text-fg-muted">
                  <Phone className="size-[18px]" />
                </span>
                <span className="flex flex-col">
                  <span className="text-sm font-medium text-fg">{contact.phone}</span>
                  <span className="text-xs text-fg-subtle">{CONTACT_INFO.phoneSubtitle}</span>
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
