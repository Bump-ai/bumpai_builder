import type { AboutContent } from "@/types";
import { CONTACT_EMAILS } from "@/lib/content/site-content";

/** Legacy About content, updated around affordability and access. */
export const ABOUT_CONTENT: AboutContent = {
  hero: {
    title: "About Bump AI",
    subtitle:
      "We're on a mission to make building with AI affordable and accessible to everyone, regardless of budget or technical background.",
  },
  story: {
    title: "Our story",
    content: `We built Bump AI after seeing people with great ideas held back by technical barriers and the cost of getting started.

Tools like Lovable showed what was possible. But we couldn't understand why building with AI had to come with such a big premium on credits. Trying an idea, making mistakes, and improving it are part of the process. We wanted more people to be able to afford that process.

So we built Bump AI. Our goal is to make turning a conversation into working software simple and affordable, whether you're testing your first idea, building a business, or solving a problem for your team.

That means a free way to get started, clear pricing, and the option on paid plans to bring your own AI key. You choose how you build and what you spend, with room to experiment along the way.

We use Bump AI to build Bump AI, including key parts of our platform and website. Building with our own tools keeps us close to the experience we're creating for everyone else.

Our mission is to give individuals and businesses the tools to build apps that solve real problems for the people who use them. We want to keep the cost of building within reach, because every dollar counts when you're starting or growing a business.

We take customer feedback seriously. It helps us see what needs to work better, and it guides what we fix, simplify, and improve next.

The future belongs to the builders, and we're here to make sure anyone with a great idea can become one.`,
  },
  values: [
    {
      icon: "code",
      title: "Innovation first",
      description:
        "We believe AI should empower everyone to build, regardless of technical background or budget. Our mission is to make app development affordable and accessible.",
    },
    {
      icon: "users",
      title: "Community driven",
      description:
        "Our roadmap is shaped by our users. We listen, learn, and build based on what you need most.",
    },
    {
      icon: "shield",
      title: "Quality focus",
      description:
        "Security, performance, and user experience guide how we build Bump. Affordable tools should still help you create work you're proud to put into the world.",
    },
    {
      icon: "heart",
      title: "Passion",
      description:
        "We're building software to unlock the potential for anyone to bring their ideas to life.",
    },
  ],
  vision: {
    title: "Our vision",
    content:
      "To create a world where every great idea can become reality, where cost and complexity no longer stand between imagination and implementation, and where technology truly serves human creativity.",
  },
  cta: {
    title: "Want to join our mission?",
    subtitle:
      "We're always looking to connect with passionate people who believe in making technology accessible to everyone.",
    email: CONTACT_EMAILS.support,
  },
};
