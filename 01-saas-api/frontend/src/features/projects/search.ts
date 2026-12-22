import type { ProjectFilters } from "./api";

/*
 * The project list's status filter and search live in the URL, so a reload or a shared link
 * shows the same list. Checked by hand (no zod in the first-load bundle); anything
 * unrecognised is dropped.
 */
export interface ProjectSearch {
  /** Undefined: every project, active and archived. */
  status?: "active" | "archived" | undefined;
  /** Part of a project's name or key. */
  q?: string | undefined;
}

export const PROJECT_SEARCH_MAX = 100; // the backend's limit

/** Every key comes back (undefined when missing or invalid): see the router gotcha. */
export function parseProjectSearch(raw: Record<string, unknown>): ProjectSearch {
  const q = typeof raw.q === "string" ? raw.q.trim().slice(0, PROJECT_SEARCH_MAX) : "";
  return {
    status: raw.status === "active" || raw.status === "archived" ? raw.status : undefined,
    q: q || undefined,
  };
}

export function hasProjectFilters(search: ProjectSearch): boolean {
  return search.status !== undefined || search.q !== undefined;
}

/** What `useProjects` (and the API) takes. */
export function toProjectFilters(search: ProjectSearch): ProjectFilters {
  return {
    status:
      search.status === "active" ? "ACTIVE" : search.status === "archived" ? "ARCHIVED" : undefined,
    q: search.q,
  };
}
