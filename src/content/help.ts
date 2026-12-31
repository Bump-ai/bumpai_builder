export interface DocCard {
  title: string;
  description: string;
  icon?: string;
  href?: string;
  label?: string;
}

export interface DocSection {
  id: string;
  title: string;
  body?: string;
  cards?: DocCard[];
  steps?: { title: string; description: string }[];
  note?: { title: string; body: string };
  prompt?: string;
  pricing?: boolean;
  faqs?: { question: string; answer: string }[];
}

export interface ProductDoc {
  slug: string;
  title: string;
  description: string;
  group: string;
  icon: string;
  intro?: string;
  dashboard?: boolean;
  sections: DocSection[];
}

export const DOC_GROUPS = ["Support"];

export const PRODUCT_DOCS: ProductDoc[] = [
  {
    slug: "welcome",
    title: "Bump AI documentation",
    description: "The complete guides are available directly from the Bump AI team.",
    group: "Support",
    icon: "book",
    sections: [{
      id: "contact",
      title: "Request the guides",
      body: "For deployment documentation or setup assistance, [email Danish](mailto:danishbangash@gmail.com). Tell us which services you already use and what you plan to build.",
    }],
  },
  {
    slug: "faq",
    title: "Questions about your app",
    description: "For help with an existing project, contact your workspace administrator.",
    group: "Support",
    icon: "help",
    sections: [{
      id: "support",
      title: "Get help",
      body: "You can also [contact support](/contact). Please leave out passwords and API keys.",
    }],
  },
];

export function docHref(slug: string): string {
  return slug === "welcome" ? "/docs" : `/docs/${slug}`;
}

export function findProductDoc(slug: string): ProductDoc | undefined {
  return PRODUCT_DOCS.find((doc) => doc.slug === slug);
}

export interface DocSearchResult {
  title: string;
  context: string;
  href: string;
  group: string;
}

/** Search both page summaries and section text, including questions and prompts. */
export function searchProductDocs(query: string): DocSearchResult[] {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) {
    return PRODUCT_DOCS.slice(0, 5).map((doc) => ({ title: doc.title, context: doc.description, href: docHref(doc.slug), group: doc.group }));
  }
  const results: (DocSearchResult & { score: number })[] = [];
  for (const doc of PRODUCT_DOCS) {
    const title = `${doc.title} ${doc.description}`.toLowerCase();
    if (terms.every((term) => title.includes(term))) {
      results.push({ title: doc.title, context: doc.description, href: docHref(doc.slug), group: doc.group, score: terms.every((term) => doc.title.toLowerCase().includes(term)) ? 10 : 8 });
      continue;
    }
    for (const section of doc.sections) {
      const text = [doc.title, section.title, section.body, section.prompt, section.note?.body, ...(section.cards ?? []).map((c) => `${c.title} ${c.description}`), ...(section.steps ?? []).map((s) => `${s.title} ${s.description}`), ...(section.faqs ?? []).map((f) => `${f.question} ${f.answer}`)].join(" ").toLowerCase();
      if (terms.every((term) => text.includes(term))) {
        const score = 1 + terms.filter((term) => `${doc.title} ${section.title}`.toLowerCase().includes(term)).length + (text.includes(query.toLowerCase().trim()) ? 2 : 0);
        results.push({ title: section.title, context: doc.title, href: `${docHref(doc.slug)}#${section.id}`, group: doc.group, score });
        break;
      }
    }
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 10);
}
