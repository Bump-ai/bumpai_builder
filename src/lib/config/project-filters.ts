import type { ProjectSortField, ProjectVisibility } from "@/types";

/** Sort fields (docs/pages/web-app/projects.md — filterOptions.ts). */
export const SORT_FIELDS: { value: ProjectSortField; label: string }[] = [
  { value: "updatedAt", label: "Last edited" },
  { value: "lastViewedAt", label: "Last viewed" },
  { value: "createdAt", label: "Created" },
  { value: "name", label: "Name" },
];

/** Order labels differ for the name field vs. date fields. */
export function orderLabels(field: ProjectSortField): { desc: string; asc: string } {
  return field === "name" ? { desc: "Z → A", asc: "A → Z" } : { desc: "Newest first", asc: "Oldest first" };
}

/** Visibility filter options (docs — visibilityOptions.ts). */
export const VISIBILITY_OPTIONS: { value: ProjectVisibility | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "not_published", label: "Not published" },
  { value: "public", label: "Public" },
  { value: "workspace", label: "Workspace members" },
  { value: "selected_members", label: "Selected members" },
];

export const PROJECTS_PAGE_SIZE = 12;
export const RECENT_PROJECTS_LIMIT = 3;
