import {
  addReferenceImage,
  createSiteHtml,
  kindForPrompt,
  replaceAccent,
  replaceHero,
  replacePricing,
} from "./preview.mjs";

const now = () => new Date().toISOString();

function stripMentions(prompt, files) {
  return files
    .reduce((text, file) => {
      const withoutName = text.split(`@${file.name}`).join(" ");
      return file.label ? withoutName.split(`@${file.label}`).join(" ") : withoutName;
    }, prompt)
    .replace(/\s+/g, " ")
    .trim();
}

function asksForReference(prompt) {
  return (
    /\b(?:use|apply|add|place|put|show|include|incorporate|replace|change|update|design|build|create)\b[\s\S]{0,80}\b(?:image|photo|picture|reference|inspiration)\b/i.test(prompt) ||
    /\b(?:use|apply|include|incorporate)\s+(?:it|this|that)\b/i.test(prompt) ||
    /\bbased\s+on\s+(?:it|this|that|the\s+(?:image|photo|picture|reference))\b/i.test(prompt)
  );
}

function titleFrom(prompt) {
  return (
    prompt.match(/["“](.+?)["”]/)?.[1] ||
    prompt.match(/\b(?:hero|headline|heading|title)\b[\s\S]*?\bto\b\s+(.+?)(?:[.!]|$)/i)?.[1]?.trim() ||
    "Built for what comes next."
  );
}

function initialFiles(kind) {
  const names = ["Header", "Hero", "Features", "Pricing", "Footer"];
  return [
    { path: "package.json", language: "json", content: JSON.stringify({ name: `${kind}-site`, scripts: { dev: "vite", build: "vite build" } }, null, 2) },
    { path: "src/main.tsx", language: "tsx", content: 'import { createRoot } from "react-dom/client";\nimport { App } from "./App";\nimport "./styles.css";\ncreateRoot(document.getElementById("root")!).render(<App />);' },
    { path: "src/App.tsx", language: "tsx", content: 'export function App() { return <main data-generated="true">Generated website</main>; }' },
    ...names.map((name) => ({ path: `src/components/${name}.tsx`, language: "tsx", content: `export function ${name}() { return <section>${name}</section>; }` })),
    { path: "src/styles.css", language: "css", content: ":root { font-family: Inter, sans-serif; }\n* { box-sizing: border-box; }" },
  ].map((file) => ({ ...file, updatedAt: now() }));
}

export function createGenerationPlan(project, input) {
  const files = input.files || [];
  const instruction = stripMentions(input.prompt || "", files);
  const attachedImages = files.filter((file) => String(file.type || file.mimeType || "").startsWith("image/"));
  const images = attachedImages.filter((file) => file.isReference);
  const latestReference = [...images, ...(project.references || [])].find((file) => file.url)?.url || "";

  if (!instruction && attachedImages.length) {
    return {
      kind: "reference",
      opening: images.length
        ? "I’ve saved the selected image as a conversation reference."
        : "I’ve attached the image to this message.",
      closing: images.length
        ? "It won’t change the preview until you ask me to use it."
        : "The preview is unchanged because the image was not selected as a reference.",
      changes: [],
      html: project.workingHtml,
    };
  }

  const initial = !project.workingHtml;
  if (initial) {
    const kind = kindForPrompt(instruction);
    const html = createSiteHtml(kind, asksForReference(instruction) ? latestReference : "");
    return {
      kind: "build",
      initial: true,
      opening: `I’ll create a polished ${kind === "generic" ? "landing page" : `${kind} website`} with a responsive layout and clear calls to action.`,
      closing: "The site is ready. I built the responsive experience, verified it, and prepared the optimized preview.",
      changes: initialFiles(kind).map((file) => ({ ...file, action: "write" })),
      html,
    };
  }

  let html = project.workingHtml;
  let changes;
  let closing = "I updated the requested section and refreshed the live preview.";

  if (latestReference && asksForReference(instruction)) {
    html = addReferenceImage(html, latestReference);
    changes = [{ path: "src/components/Hero.tsx", language: "tsx", content: 'export function Hero() { return <section data-reference-image="true">Image-led hero</section>; }', action: "edit", updatedAt: now() }];
    closing = "I applied the conversation reference image to the hero.";
  } else if (/\b(hero|headline|heading|title)\b/i.test(instruction)) {
    const title = titleFrom(instruction);
    html = replaceHero(html, title);
    changes = [{ path: "src/components/Hero.tsx", language: "tsx", content: `export function Hero() { return <section><h1>${title}</h1></section>; }`, action: "edit", updatedAt: now() }];
    closing = `I changed the hero headline to “${title}”.`;
  } else if (/\bblue\b/i.test(instruction) || /\b(button|accent|color|colour)\b/i.test(instruction)) {
    const colors = /\bgreen\b/i.test(instruction)
      ? ["#16a34a", "#15803d"]
      : /\bred\b/i.test(instruction)
        ? ["#e11d48", "#be123c"]
        : /\borange\b/i.test(instruction)
          ? ["#f97316", "#c2410c"]
          : ["#2563eb", "#1d4ed8"];
    html = replaceAccent(html, colors[0], colors[1]);
    changes = [{ path: "src/styles.css", language: "css", content: `:root { --accent: ${colors[0]}; --accent-dark: ${colors[1]}; }`, action: "edit", updatedAt: now() }];
    closing = "I updated the accent and button colors across the site.";
  } else if (/\b(pricing|price|plan)\b/i.test(instruction)) {
    html = replacePricing(html);
    changes = [{ path: "src/components/Pricing.tsx", language: "tsx", content: 'export function Pricing() { return <section><h2>One plan. Everything included.</h2><strong>$49/month</strong></section>; }', action: "edit", updatedAt: now() }];
    closing = "I redesigned the pricing section with a clearer offer.";
  } else if (/\b(?:hello|hi|thanks|thank you|explain|what)\b/i.test(instruction)) {
    return {
      kind: "chat",
      opening: "I can help with that without changing your project.",
      closing: "Your current preview and source files are unchanged.",
      changes: [],
      html,
    };
  } else {
    html = html.replace(/(<span class="eyebrow">)([\s\S]*?)(<\/span>)/i, "$1Updated experience$3");
    changes = [
      { path: "src/App.tsx", language: "tsx", content: `// Updated from prompt: ${instruction.slice(0, 160)}`, action: "edit", updatedAt: now() },
      { path: "src/styles.css", language: "css", content: "/* Refined responsive spacing */", action: "edit", updatedAt: now() },
    ];
  }

  return { kind: "build", initial: false, opening: "I’m applying that change to the existing site now.", closing, changes, html };
}

export function scenarioFlags(prompt) {
  return {
    buildFailure: /\[mock:build-fail\]/i.test(prompt),
    fatal: /\[mock:fatal\]/i.test(prompt),
    publishFailure: /\[mock:publish-fail\]/i.test(prompt),
    disconnect: /\[mock:disconnect\]/i.test(prompt),
    serverRestart: /\[mock:server-restart\]/i.test(prompt),
  };
}
