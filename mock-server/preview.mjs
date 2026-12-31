const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const themes = {
  dealership: {
    brand: "Apex Motors",
    eyebrow: "Premium vehicles · Exceptional service",
    title: "Find the drive that moves you.",
    subtitle: "Explore standout vehicles, transparent financing, and expert support from first look to final mile.",
    accent: "#2563eb",
    accentDark: "#1d4ed8",
    cards: ["Performance collection", "Flexible financing", "Service for life"],
  },
  restaurant: {
    brand: "Ember & Sage",
    eyebrow: "Seasonal kitchen · Local ingredients",
    title: "A table worth gathering around.",
    subtitle: "Ingredient-led dishes, warm hospitality, and memorable evenings inspired by the season.",
    accent: "#dc5a2a",
    accentDark: "#9a3412",
    cards: ["Seasonal menu", "Private dining", "Chef’s tasting"],
  },
  saas: {
    brand: "Northstar",
    eyebrow: "Move work forward",
    title: "Clarity for every project.",
    subtitle: "Bring planning, collaboration, and delivery into one focused workspace.",
    accent: "#7c3aed",
    accentDark: "#5b21b6",
    cards: ["Plan with confidence", "Work in sync", "Ship with focus"],
  },
  portfolio: {
    brand: "Mara Studio",
    eyebrow: "Independent design practice",
    title: "Ideas made tangible.",
    subtitle: "Strategy, identity, and digital experiences for people building a more interesting future.",
    accent: "#e11d48",
    accentDark: "#9f1239",
    cards: ["Brand systems", "Digital products", "Creative direction"],
  },
  generic: {
    brand: "Bump Studio",
    eyebrow: "A better way forward",
    title: "Make your next idea impossible to ignore.",
    subtitle: "A confident responsive landing page with clear storytelling and focused calls to action.",
    accent: "#0f766e",
    accentDark: "#115e59",
    cards: ["Built for attention", "Made to convert", "Ready everywhere"],
  },
};

export function kindForPrompt(prompt) {
  if (/\b(car|vehicle|auto|dealership|motors?)\b/i.test(prompt)) return "dealership";
  if (/\b(restaurant|cafe|food|dining|bistro|bakery)\b/i.test(prompt)) return "restaurant";
  if (/\b(saas|software|dashboard|startup|platform)\b/i.test(prompt)) return "saas";
  if (/\b(portfolio|designer|photographer|agency|studio)\b/i.test(prompt)) return "portfolio";
  return "generic";
}

export function createSiteHtml(kind, referenceUrl = "") {
  const theme = themes[kind] || themes.generic;
  const cards = theme.cards
    .map(
      (card, index) => `
        <article>
          <span>0${index + 1}</span>
          <h3>${escapeHtml(card)}</h3>
          <p>Thoughtful details and a polished experience designed around what matters most.</p>
        </article>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(theme.brand)}</title>
  <style>
    :root { --accent: ${theme.accent}; --accent-dark: ${theme.accentDark}; --ink: #111827; --muted: #64748b; }
    * { box-sizing: border-box; }
    body { margin: 0; background: #f8fafc; color: var(--ink); font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
    header { display: flex; align-items: center; justify-content: space-between; padding: 22px clamp(24px, 6vw, 88px); background: rgba(255,255,255,.9); border-bottom: 1px solid #e2e8f0; }
    header strong { font-size: 20px; letter-spacing: -.03em; }
    nav { display: flex; gap: 24px; color: var(--muted); font-size: 14px; }
    .button { display: inline-flex; align-items: center; justify-content: center; border-radius: 999px; background: var(--accent); color: white; padding: 13px 22px; text-decoration: none; font-weight: 700; box-shadow: 0 10px 25px color-mix(in srgb, var(--accent) 28%, transparent); }
    .hero { min-height: 64vh; display: grid; grid-template-columns: 1.1fr .9fr; gap: 48px; align-items: center; padding: clamp(56px, 9vw, 120px) clamp(24px, 6vw, 88px); background: radial-gradient(circle at 85% 15%, color-mix(in srgb, var(--accent) 16%, transparent), transparent 40%), white; }
    .eyebrow { color: var(--accent-dark); font-weight: 800; font-size: 12px; letter-spacing: .13em; text-transform: uppercase; }
    h1 { max-width: 760px; margin: 18px 0; font-size: clamp(48px, 7vw, 96px); line-height: .96; letter-spacing: -.065em; }
    .hero p { max-width: 640px; color: var(--muted); font-size: clamp(17px, 2vw, 21px); line-height: 1.65; }
    .hero-art { min-height: 430px; border-radius: 32px; overflow: hidden; background: linear-gradient(145deg, var(--accent), var(--accent-dark)); box-shadow: 0 35px 80px color-mix(in srgb, var(--accent-dark) 30%, transparent); position: relative; }
    .hero-art::after { content: ""; position: absolute; inset: 14%; border: 1px solid rgba(255,255,255,.4); border-radius: 50%; }
    .hero-art img { width: 100%; height: 100%; min-height: 430px; object-fit: cover; position: relative; z-index: 2; }
    .features { padding: 80px clamp(24px, 6vw, 88px); }
    .features h2 { font-size: clamp(32px, 4vw, 54px); letter-spacing: -.045em; margin: 0 0 34px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
    article { border: 1px solid #e2e8f0; border-radius: 24px; background: white; padding: 30px; box-shadow: 0 16px 35px rgba(15,23,42,.05); }
    article span { color: var(--accent); font-weight: 900; }
    article h3 { font-size: 21px; margin: 44px 0 10px; }
    article p { color: var(--muted); line-height: 1.6; }
    .pricing { margin: 0 clamp(24px, 6vw, 88px) 80px; padding: 48px; border-radius: 30px; color: white; background: var(--ink); display: flex; align-items: center; justify-content: space-between; gap: 24px; }
    .pricing h2 { margin: 0 0 8px; font-size: clamp(28px, 4vw, 48px); }
    footer { padding: 32px clamp(24px, 6vw, 88px); color: var(--muted); border-top: 1px solid #e2e8f0; }
    @media (max-width: 800px) { nav { display: none; } .hero { grid-template-columns: 1fr; } .hero-art { min-height: 300px; } .grid { grid-template-columns: 1fr; } .pricing { align-items: flex-start; flex-direction: column; } }
  </style>
</head>
<body>
  <header><strong>${escapeHtml(theme.brand)}</strong><nav><span>Work</span><span>About</span><span>Contact</span></nav><a class="button" href="#pricing">Get started</a></header>
  <main>
    <section class="hero">
      <div><span class="eyebrow">${escapeHtml(theme.eyebrow)}</span><h1>${escapeHtml(theme.title)}</h1><p>${escapeHtml(theme.subtitle)}</p><a class="button" href="#features">Explore the experience</a></div>
      <div class="hero-art">${referenceUrl ? `<img src="${escapeHtml(referenceUrl)}" alt="Uploaded inspiration" />` : ""}</div>
    </section>
    <section class="features" id="features"><h2>Everything you need to move forward.</h2><div class="grid">${cards}</div></section>
    <section class="pricing" id="pricing"><div><h2>Ready when you are.</h2><p>Start with a focused experience built to grow.</p></div><a class="button" href="#">Start today</a></section>
  </main>
  <footer>© ${new Date().getFullYear()} ${escapeHtml(theme.brand)}. Built with Bump AI.</footer>
</body>
</html>`;
}

export function replaceHero(html, title) {
  return html.replace(/<h1>[\s\S]*?<\/h1>/i, `<h1>${escapeHtml(title)}</h1>`);
}

export function replaceAccent(html, primary, dark) {
  return html.replace(/--accent:\s*#[0-9a-f]{3,8};\s*--accent-dark:\s*#[0-9a-f]{3,8};/i, `--accent: ${primary}; --accent-dark: ${dark};`);
}

export function replacePricing(html) {
  return html.replace(
    /<section class="pricing"[\s\S]*?<\/section>/i,
    `<section class="pricing" id="pricing"><div><h2>One plan. Everything included.</h2><p>Simple pricing with room to grow.</p></div><div><strong style="font-size:36px">$49</strong><span>/month</span></div><a class="button" href="#">Choose plan</a></section>`,
  );
}

export function addReferenceImage(html, url) {
  if (!url) return html;
  const image = `<img src="${escapeHtml(url)}" alt="Uploaded inspiration" />`;
  const container = /(<(?:div|aside|section)\b[^>]*class=["'][^"']*\bhero-art\b[^"']*["'][^>]*>)/i;
  const existingImage =
    /(<(?:div|aside|section)\b[^>]*class=["'][^"']*\bhero-art\b[^"']*["'][^>]*>)\s*<img[\s\S]*?\/?>/i;
  if (existingImage.test(html)) {
    return html.replace(existingImage, `$1${image}`);
  }
  return html.replace(container, `$1${image}`);
}

export function withPreviewBridge(html, { projectId, live }) {
  const script = `<script>
(() => {
  const sendState = () => parent.postMessage({ source: "bump-preview", type: "bump:preview-state", route: location.pathname + location.search + location.hash, routes: ["/"] }, "*");
  addEventListener("message", event => { if (event.data?.type === "bump:preview-request-state") sendState(); });
  addEventListener("popstate", sendState);
  sendState();
  ${live ? `const events = new EventSource("/mock/live/${encodeURIComponent(projectId)}/events"); events.addEventListener("reload", () => location.reload());` : ""}
})();
</script>`;
  return html.replace("</head>", '<script defer src="/__bump_preview_interactions.js"></script></head>').replace("</body>", `${script}</body>`);
}
