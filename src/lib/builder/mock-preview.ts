import type { ChatAttachment } from "@/types";

export interface MockSiteTheme {
  kind: "dealership" | "restaurant" | "saas" | "portfolio" | "generic";
  brand: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  accent: string;
  accentDark: string;
  cards: Array<{ title: string; text: string; meta: string }>;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => {
    const map: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };
    return map[character] ?? character;
  });

function safeReferenceUrl(references: ChatAttachment[]): string | null {
  const image = references.find((file) => file.isReference && (file.type ?? "").startsWith("image/"));
  return image?.url?.startsWith("data:image/") ? image.url : null;
}

export function createPreviewDocument(theme: MockSiteTheme, references: ChatAttachment[]): string {
  const heroImage = safeReferenceUrl(references);
  const cards = theme.cards
    .map(
      (card) => `
        <article class="card">
          <div class="card-art">${escapeHtml(card.meta)}</div>
          <div class="card-body">
            <h3>${escapeHtml(card.title)}</h3>
            <p>${escapeHtml(card.text)}</p>
            <a href="#contact">Learn more <span>→</span></a>
          </div>
        </article>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(theme.brand)}</title>
  <style>
    :root { --accent: ${theme.accent}; --accent-dark: ${theme.accentDark}; --ink: #111827; --muted: #64748b; --paper: #ffffff; }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body { margin: 0; color: var(--ink); background: #f8fafc; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    a { color: inherit; text-decoration: none; }
    .shell { width: min(1160px, calc(100% - 40px)); margin: 0 auto; }
    nav { height: 72px; display: flex; align-items: center; justify-content: space-between; gap: 24px; }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; letter-spacing: -.02em; }
    .brand-mark { width: 34px; height: 34px; border-radius: 11px; background: linear-gradient(135deg, var(--accent), var(--accent-dark)); box-shadow: 0 8px 22px color-mix(in srgb, var(--accent) 30%, transparent); }
    .nav-links { display: flex; align-items: center; gap: 24px; color: var(--muted); font-size: 14px; }
    .button { display: inline-flex; align-items: center; justify-content: center; min-height: 46px; padding: 0 20px; border-radius: 12px; background: var(--accent); color: white; font-weight: 700; box-shadow: 0 10px 25px color-mix(in srgb, var(--accent) 25%, transparent); }
    .button.secondary { background: white; color: var(--ink); border: 1px solid #e2e8f0; box-shadow: none; }
    .hero { min-height: 570px; display: grid; grid-template-columns: 1.05fr .95fr; align-items: center; gap: 54px; padding: 62px 0 80px; }
    .eyebrow { display: inline-flex; padding: 7px 11px; border-radius: 999px; color: var(--accent-dark); background: color-mix(in srgb, var(--accent) 11%, white); font-size: 12px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
    h1 { margin: 20px 0 18px; max-width: 720px; font-size: clamp(43px, 6vw, 76px); line-height: .98; letter-spacing: -.055em; }
    .lead { max-width: 620px; color: var(--muted); font-size: 18px; line-height: 1.7; }
    .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 30px; }
    .hero-art { position: relative; min-height: 430px; overflow: hidden; border-radius: 28px; background: radial-gradient(circle at 75% 20%, color-mix(in srgb, var(--accent) 75%, white), transparent 32%), linear-gradient(145deg, #0f172a, var(--accent-dark)); box-shadow: 0 30px 80px rgba(15,23,42,.22); }
    .hero-art img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .hero-art::after { content: ""; position: absolute; inset: 0; background: linear-gradient(to top, rgba(15,23,42,.48), transparent 58%); }
    .floating { position: absolute; z-index: 1; left: 24px; right: 24px; bottom: 24px; display: flex; align-items: center; justify-content: space-between; gap: 18px; padding: 18px; border-radius: 18px; color: white; background: rgba(15,23,42,.64); backdrop-filter: blur(16px); }
    .floating strong { display: block; font-size: 18px; }
    .floating span { color: #cbd5e1; font-size: 13px; }
    .section { padding: 90px 0; }
    .section-heading { display: flex; justify-content: space-between; align-items: end; gap: 30px; margin-bottom: 30px; }
    .section h2 { margin: 0; max-width: 620px; font-size: clamp(32px, 4vw, 50px); line-height: 1.04; letter-spacing: -.04em; }
    .section-heading p { max-width: 430px; margin: 0; color: var(--muted); line-height: 1.7; }
    .cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
    .card { overflow: hidden; border: 1px solid #e2e8f0; border-radius: 20px; background: white; box-shadow: 0 14px 36px rgba(15,23,42,.06); }
    .card-art { display: grid; min-height: 150px; place-items: center; color: white; background: linear-gradient(135deg, var(--accent), var(--accent-dark)); font-size: 34px; font-weight: 900; letter-spacing: -.04em; }
    .card-body { padding: 22px; }
    .card h3 { margin: 0 0 8px; font-size: 20px; }
    .card p { min-height: 48px; margin: 0 0 18px; color: var(--muted); line-height: 1.55; }
    .card a { color: var(--accent-dark); font-size: 14px; font-weight: 800; }
    .cta { margin-bottom: 72px; padding: 56px; border-radius: 28px; color: white; background: #0f172a; text-align: center; }
    .cta h2 { max-width: 720px; margin: 0 auto 14px; font-size: clamp(34px, 5vw, 56px); letter-spacing: -.045em; }
    .cta p { margin: 0 auto 26px; max-width: 580px; color: #cbd5e1; line-height: 1.7; }
    footer { padding: 30px 0 44px; color: var(--muted); border-top: 1px solid #e2e8f0; font-size: 14px; }
    @media (max-width: 800px) {
      .nav-links a:not(.button) { display: none; }
      .hero { grid-template-columns: 1fr; padding-top: 36px; }
      .hero-art { min-height: 360px; }
      .cards { grid-template-columns: 1fr; }
      .section-heading { align-items: start; flex-direction: column; }
      .cta { padding: 42px 24px; }
    }
  </style>
</head>
<body>
  <header class="shell">
    <nav>
      <a class="brand" href="/"><span class="brand-mark"></span><span>${escapeHtml(theme.brand)}</span></a>
      <div class="nav-links"><a href="#features">Explore</a><a href="#contact">About</a><a class="button" href="#contact">Get started</a></div>
    </nav>
  </header>
  <main>
    <section class="shell hero">
      <div>
        <span class="eyebrow">${escapeHtml(theme.eyebrow)}</span>
        <h1 data-bump="hero-title">${escapeHtml(theme.title)}</h1>
        <p class="lead" data-bump="hero-subtitle">${escapeHtml(theme.subtitle)}</p>
        <div class="actions"><a class="button" href="#features">Explore now</a><a class="button secondary" href="#contact">Talk to us</a></div>
      </div>
      <div class="hero-art">
        ${heroImage ? `<img src="${heroImage}" alt="Reference inspiration" />` : ""}
        <div class="floating"><div><strong>Designed around your idea</strong><span>Responsive · Fast · Ready to customize</span></div><span>↗</span></div>
      </div>
    </section>
    <section id="features" class="section shell">
      <div class="section-heading"><h2>Everything you need, thoughtfully presented.</h2><p>A polished experience with clear hierarchy, strong calls to action, and a layout that works beautifully on every screen.</p></div>
      <div class="cards">${cards}</div>
    </section>
    <section id="pricing" class="section shell" data-bump="pricing">
      <div class="cta"><h2>Ready to take the next step?</h2><p>Start today with a clear, modern experience built to convert visitors into customers.</p><a class="button" href="#contact">Start your project</a></div>
    </section>
  </main>
  <footer id="contact"><div class="shell">© ${new Date().getFullYear()} ${escapeHtml(theme.brand)}. Built with care.</div></footer>
  <script>
    window.parent.postMessage({ source: "bump-preview", type: "bump:preview-state", route: "/", routes: ["/"] }, "*");
  </script>
</body>
</html>`;
}

export function replaceHeroTitle(html: string, title: string): string {
  return html.replace(
    /(<h1 data-bump="hero-title">)([\s\S]*?)(<\/h1>)/,
    (_match, opening: string, _current: string, closing: string) => `${opening}${escapeHtml(title)}${closing}`,
  );
}

export function replaceAccent(html: string, accent: string, accentDark: string): string {
  return html
    .replace(/--accent:\s*#[0-9a-f]{6}/i, `--accent: ${accent}`)
    .replace(/--accent-dark:\s*#[0-9a-f]{6}/i, `--accent-dark: ${accentDark}`);
}

export function replacePricing(html: string): string {
  return html.replace(
    /(<section id="pricing"[\s\S]*?data-bump="pricing">)[\s\S]*?(<\/section>)/,
    `$1
      <div class="cta"><span class="eyebrow">Simple pricing</span><h2 style="margin-top:18px">One plan. Everything included.</h2><p>Launch with the complete experience for <strong style="color:white">$49/month</strong>. Upgrade or cancel whenever you like.</p><a class="button" href="#contact">Choose the complete plan</a></div>
    $2`,
  );
}

export function addReferenceImage(html: string, references: ChatAttachment[]): string {
  const url = safeReferenceUrl(references);
  if (!url) return html;
  if (/<div class="hero-art">\s*<img/i.test(html)) {
    return html.replace(/(<div class="hero-art">\s*<img src=")[^"]+/, `$1${url}`);
  }
  return html.replace(/(<div class="hero-art">)/, `$1<img src="${url}" alt="Reference inspiration" />`);
}
