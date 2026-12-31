import type { PublicEntityProfile, ShowcaseProject } from "@/types";
import { unwrapData } from "./client";

type UnknownRecord = Record<string, unknown>;

const record = (value: unknown): UnknownRecord =>
  value && typeof value === "object" ? value as UnknownRecord : {};

const text = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

const count = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

function normalizeShowcase(value: unknown): ShowcaseProject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const raw = record(item);
    const id = text(raw.id) || text(raw._id) || text(raw.projectId);
    if (!id) return [];
    return [{
      id,
      name: text(raw.name) || "Untitled project",
      screenshotUrl: text(raw.screenshotUrl),
      liveUrl: text(raw.liveUrl) || text(raw.publishedUrl),
    }];
  });
}

export function normalizePublicEntityProfile(
  response: unknown,
  entityType: "profile" | "workspace",
  fallbackHandle: string,
  showcaseResponse?: unknown,
): PublicEntityProfile | null {
  const raw = record(unwrapData(response));
  const id = text(raw.id) || text(raw._id) || text(raw.auth0Id);
  if (!id) return null;
  const socials = record(raw.socials);
  const sourceShowcase = showcaseResponse === undefined
    ? raw.showcaseProjects
    : unwrapData(showcaseResponse);
  const customLinks = Array.isArray(raw.customLinks)
    ? raw.customLinks.flatMap((item) => {
        const link = record(item);
        const label = text(link.label);
        const url = text(link.url);
        return label && url ? [{ label, url }] : [];
      })
    : [];
  const normalizedShowcase = normalizeShowcase(sourceShowcase);
  const activity = record(raw.activityStats);
  return {
    id,
    entityType,
    name: text(raw.name) || (entityType === "workspace" ? "Workspace" : "Bump AI user"),
    handle: text(raw.handle) || text(raw.username) || fallbackHandle,
    avatar: text(raw.avatar),
    banner: text(raw.banner),
    bio: text(raw.bio),
    location: text(raw.location),
    socials: {
      github: text(socials.github),
      x: text(socials.x) || text(socials.twitter),
      linkedin: text(socials.linkedin),
      instagram: text(socials.instagram),
      youtube: text(socials.youtube),
    },
    customLinks,
    showcaseProjects: normalizedShowcase,
    publicProjectCount: count(raw.publicProjectCount, normalizedShowcase.length),
    activityStats: {
      totalEdits: count(activity.totalEdits),
      activeDays: count(activity.activeDays),
      firstEditAt: text(activity.firstEditAt),
      lastEditAt: text(activity.lastEditAt),
    },
    visibility: raw.profileVisibility === "private" ? "private" : "public",
    isOwner: raw.isOwner === true || raw.isMember === true,
  };
}
