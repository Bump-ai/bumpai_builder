import type {
  BuilderFileAction,
  BuilderVirtualFile,
  ChatAttachment,
  SendBuilderMessageInput,
} from "@/types";
import {
  addReferenceImage,
  createPreviewDocument,
  replaceAccent,
  replaceHeroTitle,
  replacePricing,
  type MockSiteTheme,
} from "./mock-preview";

export interface PlannedFileChange {
  path: string;
  action: BuilderFileAction;
  content: string;
  language: string;
}

export interface MockGenerationPlan {
  opening: string;
  closing: string;
  changes: PlannedFileChange[];
  previewHtml: string;
  isInitialBuild: boolean;
  referenceOnly?: boolean;
}

const now = () => new Date().toISOString();

const THEMES: Record<MockSiteTheme["kind"], MockSiteTheme> = {
  dealership: {
    kind: "dealership",
    brand: "Apex Motors",
    eyebrow: "Premium vehicles · Exceptional service",
    title: "Find the drive that moves you.",
    subtitle: "Explore a curated inventory of standout vehicles, transparent financing, and expert support from first look to final mile.",
    accent: "#2563eb",
    accentDark: "#1d4ed8",
    cards: [
      { title: "Performance collection", text: "Distinctive vehicles selected for drivers who expect more.", meta: "SPORT" },
      { title: "Flexible financing", text: "Clear options designed around your goals and your budget.", meta: "0.9%" },
      { title: "Service for life", text: "Expert care that keeps every journey feeling brand new.", meta: "24/7" },
    ],
  },
  restaurant: {
    kind: "restaurant",
    brand: "Ember & Sage",
    eyebrow: "Seasonal kitchen · Local ingredients",
    title: "A table worth gathering around.",
    subtitle: "Ingredient-led dishes, warm hospitality, and memorable evenings inspired by the rhythm of the season.",
    accent: "#dc5a2a",
    accentDark: "#9a3412",
    cards: [
      { title: "Seasonal menu", text: "A changing menu led by local farms and peak-season produce.", meta: "FRESH" },
      { title: "Private dining", text: "Thoughtful menus and a welcoming room for your occasion.", meta: "12–40" },
      { title: "Chef’s tasting", text: "A guided expression of the kitchen in seven courses.", meta: "7 CRS" },
    ],
  },
  saas: {
    kind: "saas",
    brand: "Northstar",
    eyebrow: "Move work forward",
    title: "Clarity for every project.",
    subtitle: "Bring planning, collaboration, and delivery into one focused workspace your whole team will actually enjoy using.",
    accent: "#7c3aed",
    accentDark: "#5b21b6",
    cards: [
      { title: "Plan with confidence", text: "Turn ambitious ideas into clear, achievable milestones.", meta: "PLAN" },
      { title: "Work in sync", text: "Keep decisions, updates, and ownership in one shared place.", meta: "SYNC" },
      { title: "Ship with focus", text: "See risk early and help every team deliver its best work.", meta: "SHIP" },
    ],
  },
  portfolio: {
    kind: "portfolio",
    brand: "Mara Studio",
    eyebrow: "Independent design practice",
    title: "Ideas made tangible.",
    subtitle: "Strategy, identity, and digital experiences for people building a more interesting future.",
    accent: "#e11d48",
    accentDark: "#9f1239",
    cards: [
      { title: "Brand systems", text: "Distinctive identities made to live and grow in the real world.", meta: "IDENTITY" },
      { title: "Digital products", text: "Useful, expressive interfaces shaped around human needs.", meta: "PRODUCT" },
      { title: "Creative direction", text: "A clear point of view across every part of the experience.", meta: "DIRECTION" },
    ],
  },
  generic: {
    kind: "generic",
    brand: "Bump Studio",
    eyebrow: "A better way forward",
    title: "Make your next idea impossible to ignore.",
    subtitle: "A confident, responsive landing page with clear storytelling and conversion-focused calls to action.",
    accent: "#0f766e",
    accentDark: "#115e59",
    cards: [
      { title: "Built for attention", text: "A strong visual hierarchy that makes the important things clear.", meta: "01" },
      { title: "Made to convert", text: "Focused content and calls to action throughout the journey.", meta: "02" },
      { title: "Ready everywhere", text: "A responsive experience with thoughtful mobile behavior.", meta: "03" },
    ],
  },
};

function kindFor(prompt: string): MockSiteTheme["kind"] {
  if (/\b(car|vehicle|auto|dealership|motors?)\b/i.test(prompt)) return "dealership";
  if (/\b(restaurant|cafe|food|dining|bistro|bakery)\b/i.test(prompt)) return "restaurant";
  if (/\b(saas|software|dashboard|startup|platform)\b/i.test(prompt)) return "saas";
  if (/\b(portfolio|designer|photographer|agency|studio)\b/i.test(prompt)) return "portfolio";
  return "generic";
}

function initialChanges(theme: MockSiteTheme): PlannedFileChange[] {
  const component = (name: string, description: string) => ({
    path: `src/components/${name}.tsx`,
    action: "create" as const,
    language: "tsx",
    content: `export function ${name}() {\n  return <section aria-label="${description}">${description}</section>;\n}\n`,
  });
  return [
    { path: "package.json", action: "create", language: "json", content: JSON.stringify({ name: theme.brand.toLowerCase().replace(/\W+/g, "-"), scripts: { dev: "vite" }, dependencies: { "@vitejs/plugin-react": "latest", vite: "latest", react: "latest", "react-dom": "latest" } }, null, 2) },
    { path: "src/main.tsx", action: "create", language: "tsx", content: `import React from "react";\nimport { createRoot } from "react-dom/client";\nimport { App } from "./App";\nimport "./styles.css";\n\ncreateRoot(document.getElementById("root")!).render(<App />);\n` },
    { path: "src/App.tsx", action: "create", language: "tsx", content: `import { Header } from "./components/Header";\nimport { Hero } from "./components/Hero";\nimport { Features } from "./components/Features";\nimport { Pricing } from "./components/Pricing";\nimport { Footer } from "./components/Footer";\n\nexport function App() {\n  return <><Header /><main><Hero /><Features /><Pricing /></main><Footer /></>;\n}\n` },
    component("Header", `${theme.brand} navigation`),
    { path: "src/components/Hero.tsx", action: "create", language: "tsx", content: `export function Hero() {\n  return <section><p>${theme.eyebrow}</p><h1>${theme.title}</h1><p>${theme.subtitle}</p></section>;\n}\n` },
    component("Features", `${theme.cards.length} feature cards`),
    component("Pricing", "Call to action and pricing"),
    component("Footer", `${theme.brand} footer`),
    { path: "src/styles.css", action: "create", language: "css", content: `:root { --accent: ${theme.accent}; --accent-dark: ${theme.accentDark}; }\n* { box-sizing: border-box; }\nbody { margin: 0; font-family: Inter, system-ui, sans-serif; }\n` },
  ];
}

function requestedTitle(prompt: string): string {
  const quoted = prompt.match(/["“](.+?)["”]/)?.[1];
  if (quoted) return quoted;
  const afterTo = prompt.match(/\b(?:hero|headline|heading|title)\b[\s\S]*?\bto\b\s+(.+?)(?:[.!]|$)/i)?.[1]?.trim();
  return afterTo || "Built for the road ahead.";
}

function instructionWithoutAttachmentMentions(input: SendBuilderMessageInput): string {
  const withoutMentions = input.files.reduce(
    (text, file) => {
      const withoutName = text.split(`@${file.name}`).join(" ");
      return file.label ? withoutName.split(`@${file.label}`).join(" ") : withoutName;
    },
    input.prompt,
  );
  return withoutMentions.replace(/\s+/g, " ").trim();
}

function asksToApplyReference(prompt: string): boolean {
  return (
    /\b(?:use|apply|add|place|put|show|include|incorporate|replace|change|update|design|build|create)\b[\s\S]{0,80}\b(?:image|photo|picture|reference|inspiration)\b/i.test(prompt) ||
    /\b(?:image|photo|picture|reference)\b[\s\S]{0,80}\b(?:use|apply|add|place|include|replace|change|update)\b/i.test(prompt) ||
    /\b(?:use|apply|include|incorporate)\s+(?:it|this|that)\b/i.test(prompt) ||
    /\bbased\s+on\s+(?:it|this|that|the\s+(?:image|photo|picture|reference))\b/i.test(prompt)
  );
}

function upsertFile(files: BuilderVirtualFile[], change: PlannedFileChange): BuilderVirtualFile[] {
  const next = files.filter((file) => file.path !== change.path);
  next.push({ path: change.path, content: change.content, language: change.language, updatedAt: now() });
  return next;
}

export function applyPlannedChanges(files: BuilderVirtualFile[], changes: PlannedFileChange[]): BuilderVirtualFile[] {
  return changes.reduce(upsertFile, files);
}

export function planMockGeneration(
  input: SendBuilderMessageInput,
  currentFiles: BuilderVirtualFile[],
  currentPreviewHtml: string | null,
  references: ChatAttachment[],
): MockGenerationPlan {
  const prompt = instructionWithoutAttachmentMentions(input);
  const attachedImages = input.files.filter((file) =>
    (file.type ?? file.mimeType ?? "").startsWith("image/"),
  );
  const selectedImages = attachedImages.filter((file) => file.isReference);
  if (!prompt && attachedImages.length) {
    return {
      isInitialBuild: false,
      referenceOnly: true,
      opening: selectedImages.length
        ? "I’ve saved the selected image as a conversation reference."
        : "I’ve attached the image to this message.",
      closing: selectedImages.length
        ? "It won’t change the live preview until you ask me to use or apply it."
        : "The preview is unchanged because the image was not selected as a reference.",
      changes: [],
      previewHtml: currentPreviewHtml ?? "",
    };
  }

  const isInitialBuild = currentFiles.length === 0 || !currentPreviewHtml;
  if (isInitialBuild) {
    const theme = THEMES[kindFor(prompt)];
    const applyReference = asksToApplyReference(prompt);
    return {
      isInitialBuild: true,
      opening: `I’ll create a polished ${theme.kind === "generic" ? "landing page" : `${theme.kind} website`} with a strong responsive layout and clear calls to action.`,
      closing: `The ${theme.brand} site is ready. I created the full responsive experience, connected the sections, and prepared the live preview. You can now ask me to change copy, colors, layout, pricing, or imagery.`,
      changes: initialChanges(theme),
      previewHtml: createPreviewDocument(theme, applyReference ? references : []),
    };
  }

  let html = currentPreviewHtml;
  let changes: PlannedFileChange[];
  let summary = "I updated the requested section and refreshed the live preview.";

  if (/\b(hero|headline|heading|title)\b/i.test(prompt)) {
    const title = requestedTitle(prompt);
    html = replaceHeroTitle(html, title);
    changes = [{
      path: "src/components/Hero.tsx",
      action: "edit",
      language: "tsx",
      content: `export function Hero() {\n  return <section><h1>${title}</h1></section>;\n}\n`,
    }];
    summary = `I changed the hero headline to “${title}” and updated the preview.`;
  } else if (/\bblue\b/i.test(prompt) || /\b(button|accent|color|colour)\b/i.test(prompt)) {
    const color = /\bgreen\b/i.test(prompt)
      ? ["#16a34a", "#15803d"]
      : /\bred\b/i.test(prompt)
        ? ["#e11d48", "#be123c"]
        : /\borange\b/i.test(prompt)
          ? ["#f97316", "#c2410c"]
          : ["#2563eb", "#1d4ed8"];
    html = replaceAccent(html, color[0], color[1]);
    changes = [{
      path: "src/styles.css",
      action: "edit",
      language: "css",
      content: `:root { --accent: ${color[0]}; --accent-dark: ${color[1]}; }\n`,
    }];
    summary = "I updated the primary accent and button colors across the site.";
  } else if (/\b(pricing|price|plan)\b/i.test(prompt)) {
    html = replacePricing(html);
    changes = [{
      path: "src/components/Pricing.tsx",
      action: "edit",
      language: "tsx",
      content: `export function Pricing() {\n  return <section><h2>One plan. Everything included.</h2><strong>$49/month</strong></section>;\n}\n`,
    }];
    summary = "I redesigned the pricing section with a clearer plan and stronger call to action.";
  } else if (references.length > 0 && asksToApplyReference(prompt)) {
    html = addReferenceImage(html, references);
    changes = [{
      path: "src/components/Hero.tsx",
      action: "edit",
      language: "tsx",
      content: `export function Hero() {\n  return <section data-reference-image="true">Reference-led hero artwork</section>;\n}\n`,
    }];
    summary = "I used the conversation’s reference image as the hero artwork and kept it associated with future requests.";
  } else {
    html = html.replace(
      /(<span class="eyebrow">)([\s\S]*?)(<\/span>)/,
      `$1Updated experience$3`,
    );
    changes = [
      { path: "src/App.tsx", action: "edit", language: "tsx", content: `// Updated from prompt: ${prompt.slice(0, 160)}\nexport function App() { return <main>Updated experience</main>; }\n` },
      { path: "src/styles.css", action: "edit", language: "css", content: "/* Refined spacing and responsive presentation */\n" },
    ];
  }

  return {
    isInitialBuild: false,
    opening: "I’m applying that change to the existing site now.",
    closing: summary,
    changes,
    previewHtml: html,
  };
}

export function shouldMockFailure(prompt: string): boolean {
  return /\[fail\]|\b(?:simulate|force|test)\s+(?:a\s+)?(?:failure|error)\b/i.test(prompt);
}
