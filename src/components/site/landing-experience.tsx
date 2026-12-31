"use client";

import * as React from "react";
import Image from "next/image";
import Link from "next/link";
import { SiGithub, SiGmail, SiGoogledrive, SiGooglesearchconsole, SiN8N, SiResend, SiShopify, SiStripe, SiSupabase } from "react-icons/si";
import { LogoMark } from "@/components/brand/logo";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Code2,
  Expand,
  GitBranch,
  Monitor,
  Plus,
  Smartphone,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import s from "./landing.module.css";
import { FeatureMark } from "./landing-feature-mark";
import { CONTACT_EMAILS } from "@/lib/content/site-content";
import { FREE_DAILY_CREDITS, FREE_WELCOME_CREDITS, STRIPE_UNIT_TIERS } from "../../../server/billing/catalog";

const solo = STRIPE_UNIT_TIERS.find((tier) => tier.planId === "solo")!;

const integrations = [
  ["GitHub sync", SiGithub, "#24292f", "Keep Builder edits and commits on your connected branch in sync."],
  ["Google Search Console", SiGooglesearchconsole, "#1959b4", "Verify your site, submit its sitemap, and see which searches bring visitors."],
  ["Stripe", SiStripe, "#635bff", "Accept one-time payments or sell subscriptions."],
  ["Shopify", SiShopify, "#437323", "Connect your catalog and send shoppers to Shopify checkout."],
  ["GitHub API", SiGithub, "#24292f", "Give your app access to repositories, issues, and pull requests."],
  ["Resend", SiResend, "#151515", "Send email from your app through your own Resend account."],
  ["Supabase", SiSupabase, "#176349", "Connect your own Supabase project for data and sign-in."],
  ["Bump AI Database", LogoMark, "#554193", "Use Bump’s built-in PostgreSQL and authentication for your app."],
] as const;

const projects = [
  {
    name: "Butter & Bloom",
    kind: "Bakery storefront",
    desktop: "butter-bloom-desktop",
    mobile: "butter-bloom-mobile",
    alt: "Butter & Bloom bakery storefront with a berry layer cake and a menu of fresh bakes",
    theme: "bakery",
  },
  {
    name: "Los Santos After Hours",
    kind: "Interactive city guide",
    desktop: "los-santos-desktop",
    mobile: "los-santos-mobile",
    alt: "Los Santos After Hours game guide with a city skyline and guides to the world, story, and vehicles",
    theme: "guide",
  },
  {
    name: "Verdant",
    kind: "Fashion boutique",
    desktop: "fashion-store",
    mobile: "fashion-store-mobile",
    alt: "Verdant fashion storefront showing an editorial campaign and its clothing collection",
    theme: "fashion",
  },
] as const;

const prompts = [
  [
    "Bakery shop",
    "Build a neighborhood bakery storefront with a seasonal cake menu, product filters, and a shopping bag.",
  ],
  ["City guide", "Build a mobile-friendly city guide with neighborhood stories, a map, and saved places."],
  ["Team dashboard", "Build a team dashboard with sign-in, project milestones, and a shared task list."],
] as const;

function Showcase() {
  const [index, setIndex] = React.useState(0);
  const [view, setView] = React.useState<"desktop" | "mobile">("desktop");
  const [expanded, setExpanded] = React.useState(false);
  const project = projects[index];
  const src = "/landing/" + project[view] + ".webp";
  const alt = project.alt + " on " + view;
  return (
    <div className={s.gallery} aria-label="Projects built with Bump AI">
      <div className={s.galleryTools}>
        <span>Built with Bump AI</span>
        <div className={s.viewControls} role="group" aria-label="Screenshot viewport">
          {(
            [
              ["desktop", Monitor],
              ["mobile", Smartphone],
            ] as const
          ).map(([mode, Icon]) => (
            <button
              type="button"
              key={mode}
              aria-label={mode === "desktop" ? "Desktop view" : "Mobile view"}
              aria-pressed={view === mode}
              onClick={() => setView(mode)}
            >
              <Icon size={15} />
            </button>
          ))}
          <button type="button" aria-label="Enlarge screenshot" onClick={() => setExpanded(true)}>
            <Expand size={15} />
          </button>
        </div>
      </div>
      <div className={s.stage} data-theme={project.theme}>
        <div className={view === "desktop" ? s.browser : s.phone}>
          {view === "desktop" && (
            <div className={s.browserBar} aria-hidden="true">
              <i />
              <i />
              <i />
              <span>{project.name}</span>
            </div>
          )}
          <Image
            key={src}
            src={src}
            alt={alt}
            width={view === "desktop" ? 1440 : 390}
            height={view === "desktop" ? 920 : 844}
            unoptimized
            priority={index === 0 && view === "desktop"}
            className={s.capture}
          />
        </div>
      </div>
      <div className={s.choices} role="group" aria-label="Choose a project">
        {projects.map((p, i) => (
          <button key={p.name} type="button" aria-pressed={index === i} onClick={() => setIndex(i)}>
            <span>{p.name}</span>
            <small>{p.kind}</small>
          </button>
        ))}
      </div>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="w-[94vw] max-w-6xl sm:max-w-6xl">
          <DialogHeader>
            <DialogTitle>{project.name}</DialogTitle>
            <DialogDescription>
              {project.kind} · {view === "desktop" ? "Desktop" : "Mobile"} preview
            </DialogDescription>
          </DialogHeader>
          <Image
            src={src}
            alt={alt}
            width={view === "desktop" ? 1440 : 390}
            height={view === "desktop" ? 920 : 844}
            unoptimized
            className="mx-auto h-auto max-h-[70dvh] w-auto max-w-full rounded-md object-contain"
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ProjectGallerySlides() {
  const track = React.useRef<HTMLDivElement>(null);
  const [index, setIndex] = React.useState(0);

  function goTo(next: number) {
    const el = track.current;
    if (el) el.scrollTo({ left: next * el.clientWidth });
  }

  return (
    <div onKeyDown={(event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        goTo(Math.max(0, Math.min(projects.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1))));
      }
    }}>
      <div className={s.slideTrack} ref={track} tabIndex={0} role="group" aria-label="Project screenshots"
        onScroll={({ currentTarget }) => {
          const nearest = Math.round(currentTarget.scrollLeft / currentTarget.clientWidth);
          setIndex(Math.max(0, Math.min(projects.length - 1, nearest)));
        }}>
        {projects.map((project, i) => (
          <div className={s.slide} key={project.name} aria-hidden={i !== index}>
            <picture>
              <source media="(max-width: 600px)" srcSet={`/landing/${project.mobile}.webp`} />
              <Image src={`/landing/${project.desktop}.webp`} alt={project.alt} width={1440} height={920} unoptimized />
            </picture>
          </div>
        ))}
      </div>
      <div className={s.slideFooter}>
        <div aria-live="polite" aria-atomic="true">
          <strong>{projects[index].name}</strong>
          <small>{index + 1} of {projects.length} · {projects[index].kind}</small>
        </div>
        <div>
          <Button variant="outline" size="icon" aria-label="Previous project" disabled={index === 0} onClick={() => goTo(index - 1)}><ArrowLeft /></Button>
          <Button variant="outline" size="icon" aria-label="Next project" disabled={index === projects.length - 1} onClick={() => goTo(index + 1)}><ArrowRight /></Button>
        </div>
      </div>
    </div>
  );
}

function LandingPricing() {
  return (
    <section id="pricing" className={s.pricingBand} aria-labelledby="pricing-heading">
      <div className={s.pricingInner}>
        <div className={s.pricingCopy}>
          <p className={s.pricingLabel}>Pricing</p>
          <h2 id="pricing-heading">Build and host your site <em>from ${solo.monthlyPriceUsd} a month.</em></h2>
          <p>Solo comes with {solo.credits} monthly credits and
            hosting for your published sites. Some AI builders charge roughly 3 to 5 times as much to start.</p>
          <h3>Bring your own AI key</h3>
          <p>Choose your model and pay your provider directly for tokens. Bump credits cover only active agent
            time and images Bump generates. Leaving the editor open costs
            no runtime credits. We’re working to bring the cost of active builds down further.</p>
          <div className={s.pricingLinks}>
            <Button asChild><Link href="/pricing">See plans <ArrowRight size={16} /></Link></Button>
            <Link href="/docs/credits-and-byok" className={s.link}>How credits work <ArrowRight size={15} /></Link>
          </div>
        </div>
        <aside className={s.freePlan} aria-labelledby="free-plan-heading">
          <p className={s.pricingLabel}>Free plan</p>
          <h3 id="free-plan-heading">Build your first <em>three web apps</em> for free.</h3>
          <p>Start with {FREE_WELCOME_CREDITS} welcome credits, no card required. Get {FREE_DAILY_CREDITS} free credits
            each day after signup to keep building.</p>
          <Dialog>
            <DialogTrigger asChild>
              <button type="button" className={s.galleryTrigger}>Explore three example apps <ArrowRight size={16} /></button>
            </DialogTrigger>
            <DialogContent className="max-h-[92dvh] w-[94vw] max-w-4xl gap-3 overflow-y-auto p-4 sm:p-5">
              <DialogHeader className="pr-8">
                <DialogTitle>Built with Bump AI</DialogTitle>
                <DialogDescription>Explore three projects from the showcase.</DialogDescription>
              </DialogHeader>
              <ProjectGallerySlides />
            </DialogContent>
          </Dialog>
        </aside>
      </div>
    </section>
  );
}

export function LandingExperience({ signedIn = false }: { signedIn?: boolean }) {
  const [prompt, setPrompt] = React.useState("");
  const [authDialogOpen, setAuthDialogOpen] = React.useState(false);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const dashboardReturnTo = prompt.trim()
    ? `/dashboard?prompt=${encodeURIComponent(prompt.trim())}`
    : "/dashboard";
  const signInHref = signedIn
    ? dashboardReturnTo
    : `/auth/login?returnTo=${encodeURIComponent(dashboardReturnTo)}`;
  const signUpHref = `/auth/login?screen_hint=signup&returnTo=${encodeURIComponent(dashboardReturnTo)}`;
  React.useEffect(() => {
    const url = new URL(window.location.href);
    if (url.pathname === "/" && url.searchParams.get("homepage") === "1") {
      url.searchParams.delete("homepage");
      window.history.replaceState(null, "", url);
    }
  }, []);
  function startBuilding() {
    if (!prompt.trim()) return;
    if (signedIn) window.location.assign(dashboardReturnTo);
    else setAuthDialogOpen(true);
  }
  return (
    <div className={s.page}>
      <section className={s.hero}>
        <div className={s.heroInner}>
          <div className={s.intro}>
            <h1>
              Build apps with <em>your choice of AI.</em>
            </h1>
            <p>
              Describe your idea and watch it take shape in a live preview. Build with Bump’s AI or your own API key.
              Edit the code and publish when you’re ready.
            </p>
            <div className={s.composer}>
              <textarea
                ref={input}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") startBuilding();
                }}
                aria-label="Describe the app you want to build"
                placeholder="What would you like to build?"
              />
              <div className={s.composerTools}>
                <Popover>
                  <PopoverTrigger asChild>
                    <button className={s.utility} type="button" aria-label="Add images or references">
                      <Plus size={17} />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="space-y-2 text-sm">
                    <p>Attach images or references in your workspace.</p>
                    <Link className={s.link} href={signInHref}>
                      {signedIn ? "Open workspace" : "Sign in"} <ArrowRight size={13} />
                    </Link>
                  </PopoverContent>
                </Popover>
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className={s.mode}>
                      Build <ChevronDown size={13} />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="space-y-2 text-sm">
                    <p>Choose Plan or Build in your workspace.</p>
                    <Link className={s.link} href={signInHref}>
                      {signedIn ? "Open workspace" : "Sign in"} <ArrowRight size={13} />
                    </Link>
                  </PopoverContent>
                </Popover>
                <Button disabled={!prompt.trim()} onClick={startBuilding}>
                  Start building <ArrowRight />
                </Button>
              </div>
            </div>
            <div className={s.prompts}>
              {prompts.map(([label, value]) => (
                <button
                  type="button"
                  key={label}
                  onClick={() => {
                    setPrompt(value);
                    input.current?.focus();
                  }}
                >
                  {label}
                  <ArrowUpRight size={12} />
                </button>
              ))}
            </div>
          </div>
          <Showcase />
        </div>
      </section>
      <LandingPricing />
      <section className={s.features} aria-labelledby="tools-heading">
        <h2 id="tools-heading">What happens after the first build?</h2>
        <div className={s.largeCards}>
          <article className={s.featureCard}>
            <div className={s.cardCopy}>
              <FeatureMark name="editor" />
              <h3>Make the next edit yourself</h3>
              <p>
                Open the code editor to change a component, check it in the live preview, or sync a repository to
                work in GitHub.
              </p>
            </div>
            <div className={s.codeArt} aria-label="Example React component">
              <div className={s.file}>
                <Code2 size={14} /> ProductCard.tsx <GitBranch size={14} />
              </div>
              <pre>
                <code>
                  <b>export function</b> ProductCard({"{"} product {"}"}) {"{"}
                  {"\n"} <b>return</b> ({"\n"} &lt;<i>article</i>&gt;{"\n"} &lt;<i>h2</i>&gt;{"{"}product.name{"}"}
                  &lt;/<i>h2</i>&gt;{"\n"} &lt;/<i>article</i>&gt;{"\n"} );{"\n"}
                  {"}"}
                </code>
              </pre>
            </div>
          </article>
          <article className={s.featureCard}>
            <div className={s.cardCopy}>
              <FeatureMark name="shop" />
              <h3>Sell products or subscriptions</h3>
              <p>
                Connect Shopify to give your catalog a custom storefront and send shoppers to checkout.
                Use Stripe in your app for one-time purchases or recurring subscriptions.
              </p>
              <Link className={s.link} href="/docs/connect-shopify">
                Shopify setup <ArrowUpRight size={14} />
              </Link>
            </div>
            <div className={s.catalog}>
              <Image
                src="/landing/butter-bloom-menu.webp"
                width={1440}
                height={920}
                sizes="(max-width: 700px) 90vw, 520px"
                alt="The bake shop product catalog in the Butter & Bloom demo"
                unoptimized
              />
            </div>
          </article>
        </div>
        <div className={s.tools}>
          <article>
            <FeatureMark name="database" />
            <h3>Store data and sign users in</h3>
            <p>
              Save records and add private pages with Bump’s built-in PostgreSQL and sign-in. Already using Supabase?
              Connect your project and use its database and Supabase Auth.
            </p>
            <Link className={s.link} href="/docs/data-and-integrations">
              Database and sign-in <ArrowUpRight size={14} />
            </Link>
          </article>
          <article>
            <FeatureMark name="security" />
            <h3>Review security findings</h3>
            <p>Scan your project, inspect the findings, and ask Builder to fix issues before you publish.</p>
          </article>
          <article aria-label="Google Search Console integration">
            <FeatureMark name="analytics" />
            <h3>See how people find your app</h3>
            <p>
              Track visits with analytics. Connect Google Search Console to review search performance, verify
              ownership, and submit sitemaps.
            </p>
            <Link className={s.link} href="/privacy#section-4">
              How Bump AI uses Google data <ArrowUpRight size={14} />
            </Link>
          </article>
        </div>
      </section>
      <section id="connectors" className={s.integrations} aria-labelledby="connectors-heading">
        <div className={s.integrationIntro}>
          <h2 id="connectors-heading">Connectors &amp; integrations</h2>
          <Link className={s.link} href="/docs/connectors">Explore the connector guide <ArrowRight size={15} /></Link>
        </div>
        <dl className={s.integrationList}>
          {integrations.map(([name, Mark, ink, description]) => (
            <div key={name}>
              <dt><span className={s.connectorMark} style={{ backgroundColor: ink }} aria-hidden="true"><Mark /></span>{name}</dt>
              <dd>{description}</dd>
            </div>
          ))}
        </dl>
        <div className={s.upcoming}>
          <strong>Coming soon</strong>
          <ul aria-label="Upcoming connectors">
            <li><SiN8N aria-hidden="true" />n8n</li>
            <li><SiGmail aria-hidden="true" />Gmail</li>
            <li><SiGoogledrive aria-hidden="true" />Google Drive</li>
          </ul>
        </div>
      </section>
      <section id="migration" className={s.migration} aria-labelledby="migration-heading">
        <div className={s.migrationInner}>
          <div>
            <h2 id="migration-heading">Bring your existing app to Bump AI.</h2>
            <p>Built on Lovable, Base44, Replit, or another platform? We’ll walk you through moving
              your app yourself, free of charge. Ask us how to import your source code, recreate
              pages from your live site, or plan the move for your data and sign-in.</p>
          </div>
          <div className={s.migrationContact}>
            <h3>Tell us about your app</h3>
            <p>Share your site’s address, where you built it, and what you’d like to bring over.</p>
            <Button asChild><a href={`mailto:${CONTACT_EMAILS.support}?subject=Help%20moving%20my%20app%20to%20Bump%20AI`}>Email us for free guidance <ArrowUpRight /></a></Button>
            <Link className={s.link} href="/contact">Use the contact form</Link>
          </div>
        </div>
      </section>
      <section className={s.closing}>
        <div>
          <h2>What will you build first?</h2>
          <p>Start for free. Publish on a Bump subdomain or connect your own domain on a paid plan.</p>
        </div>
        <div>
          <Button asChild size="lg">
            <Link href={signedIn ? "/dashboard" : "/welcome"}>
              Build an app <ArrowRight />
            </Link>
          </Button>
          <Link href="/pricing" className={s.link}>
            View pricing <ArrowRight size={15} />
          </Link>
        </div>
      </section>
      <Dialog open={authDialogOpen} onOpenChange={setAuthDialogOpen}>
        <DialogContent className="w-[94vw] max-w-md">
          <DialogHeader>
            <DialogTitle>Ready to start building?</DialogTitle>
            <DialogDescription>
              Create a free account or sign in to continue. Your prompt will be ready in the dashboard.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col-reverse items-stretch sm:flex-row sm:items-center">
            <Button asChild variant="secondary">
              <Link href={signInHref}>Sign in</Link>
            </Button>
            <Button asChild>
              <Link href={signUpHref}>Create free account</Link>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
