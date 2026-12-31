import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronRight, Info } from "lucide-react";
import { PRODUCT_DOCS, docHref, type DocSection, type ProductDoc } from "@/content/help";
import { BILLING_TIERS, FREE_DAILY_CREDITS, FREE_WELCOME_CREDITS } from "../../../server/billing/catalog";
import { DocsIcon } from "./docs-icon";
import { CopyButton, DocsTableOfContents } from "./docs-interactions";
import styles from "./docs.module.css";

function Prose({ children }: { children: string }) {
  return <div className={styles.prose}><Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <Link href={href ?? "#"}>{children}</Link>, table: ({ children }) => <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="Comparison table"><table>{children}</table></div> }}>{children}</Markdown></div>;
}

function Plans() {
  const details = [
    { id: "free", name: "Free", credits: `${FREE_DAILY_CREDITS} daily credits`, description: "Try your first idea", features: [`${FREE_WELCOME_CREDITS} welcome credits`, "Bump subdomain publishing"], price: BILLING_TIERS.find((tier) => tier.planId === "free")! },
    { id: "solo", name: "Solo", credits: "100 monthly credits", description: "A workspace of your own", features: ["BYOK", "Custom domains", "1 builder"], price: BILLING_TIERS.find((tier) => tier.planId === "solo")! },
    { id: "team", name: "Team", credits: "100 shared monthly credits", description: "Bring your people together", features: ["Workspace collaboration", "BYOK", "Custom domains"], price: BILLING_TIERS.find((tier) => tier.planId === "team")! },
  ];
  return <><div className={styles.plans}>{details.map((plan) => <Link href="/pricing" key={plan.id} className={plan.id === "solo" ? styles.featuredPlan : undefined} aria-label={`Compare ${plan.name} pricing`}><span className={styles.planName}>{plan.name}{plan.id === "solo" && <span>For builders</span>}</span><span className={styles.planDescription}>{plan.description}</span><div className={styles.price}><strong>${plan.price.monthlyPriceUsd}</strong><span>/ month</span></div><span className={styles.planCredits}>{plan.credits}</span><ul>{plan.features.map((feature) => <li key={feature}><Check size={13} aria-hidden="true" />{feature}</li>)}</ul><span className={styles.planLink}>Explore {plan.name}<ArrowUpRight size={14} aria-hidden="true" /></span></Link>)}</div><p className={styles.pricingFootnote}>Paid plans shown at their starting allowance. <Link href="/pricing">Compare all tiers <ArrowRight size={12} aria-hidden="true" /></Link></p></>;
}

function SectionContent({ section }: { section: DocSection }) {
  return <>
    {section.body && <Prose>{section.body}</Prose>}
    {section.cards && <div className={styles.cards}>{section.cards.map((card) => {
      const content = <><span className={styles.cardIcon}><DocsIcon name={card.icon} /></span><h3>{card.title}</h3><p>{card.description}</p>{card.label && <span className={styles.cardLink}>{card.label}<ArrowRight size={14} aria-hidden="true" /></span>}</>;
      return card.href ? <Link key={card.title} href={card.href} className={styles.card}>{content}</Link> : <div key={card.title} className={styles.card}>{content}</div>;
    })}</div>}
    {section.steps && <ol className={styles.steps}>{section.steps.map((step, index) => <li key={step.title}><span className={styles.stepNumber}>{index + 1}</span><div><h3>{step.title}</h3><p>{step.description}</p></div></li>)}</ol>}
    {section.prompt && <div className={styles.prompt}><div><span><DocsIcon name="message" /> Try this prompt</span><CopyButton text={section.prompt} label="Copy prompt" /></div><p>{section.prompt}</p></div>}
    {section.note && <aside className={styles.note}><Info size={18} aria-hidden="true" /><div><strong>{section.note.title}</strong><Prose>{section.note.body}</Prose></div></aside>}
    {section.pricing && <Plans />}
    {section.faqs && <div className={styles.faqs}>{section.faqs.map((faq) => <details key={faq.question}><summary>{faq.question}<ChevronRight size={16} aria-hidden="true" /></summary><Prose>{faq.answer}</Prose></details>)}</div>}
  </>;
}

function plainPage(doc: ProductDoc) {
  return [`# ${doc.title}`, doc.description, doc.intro, ...doc.sections.map((section) => [`## ${section.title}`, section.body, ...(section.cards ?? []).map((card) => `### ${card.title}\n${card.description}${card.href ? `\n${card.href}` : ""}`), ...(section.steps ?? []).map((step, i) => `${i + 1}. ${step.title}: ${step.description}`), section.prompt, section.note ? `${section.note.title}\n${section.note.body}` : "", ...(section.faqs ?? []).map((faq) => `### ${faq.question}\n${faq.answer}`), section.pricing ? "Compare plans: https://builder.example.com/pricing" : ""].filter(Boolean).join("\n\n"))].filter(Boolean).join("\n\n");
}

export function ProductDocPage({ doc }: { doc: ProductDoc }) {
  const index = PRODUCT_DOCS.findIndex((page) => page.slug === doc.slug);
  const previous = PRODUCT_DOCS[index - 1];
  const next = PRODUCT_DOCS[index + 1];
  return <div className={styles.articleGrid}>
    <article id="docs-content" className={styles.article}>
      <header className={styles.articleHeader}>
        <div className={styles.eyebrow}><span>{doc.group}</span><span className={styles.readingTime}>{Math.max(2, Math.ceil(plainPage(doc).split(/\s+/).length / 210))} min read</span></div>
        <h1>{doc.title}</h1>
        <p>{doc.description}</p>
      </header>
      {doc.intro && <Prose>{doc.intro}</Prose>}
      {doc.sections.map((section) => <section key={section.id} id={section.id} className={styles.section}><h2><a href={`#${section.id}`}>{section.title}<span aria-hidden="true">#</span></a></h2><SectionContent section={section} /></section>)}
      <div className={styles.articleEnd}><span>Keep building. We’re here to help.</span><Link href="/contact">Get in touch <ArrowUpRight size={14} aria-hidden="true" /></Link></div>
      <nav className={styles.pagination} aria-label="Previous and next documentation pages">{previous ? <Link href={docHref(previous.slug)}><ArrowLeft size={17} aria-hidden="true" /><span><small>Previous</small><strong>{previous.title}</strong></span></Link> : <span />}{next && <Link href={docHref(next.slug)} className={styles.nextPage}><span><small>Up next</small><strong>{next.title}</strong></span><ArrowRight size={17} aria-hidden="true" /></Link>}</nav>
    </article>
    <DocsTableOfContents sections={doc.sections.map(({ id, title }) => ({ id, title }))} />
  </div>;
}
