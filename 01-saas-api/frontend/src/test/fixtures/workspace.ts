import type { WorkspaceRole } from "@/lib/api/responses";

/** A GET /tenants row as the backend sends it today: snake_case, with the user's role. */
export function workspaceRow(
  overrides: Partial<{ id: string; name: string; slug: string; role: WorkspaceRole }> = {},
) {
  return {
    id: "0190c7e0-0000-7000-8000-0000000000w1",
    name: "Harbor Labs",
    slug: "harbor-labs",
    avatar_url: null,
    enforce_2fa: false,
    sso_required: false,
    deleted_at: null,
    created_at: "2026-11-02T09:30:00.000Z",
    updated_at: "2026-11-02T09:30:00.000Z",
    role: "OWNER" as WorkspaceRole,
    ...overrides,
  };
}

/** The same row without the role: how create and get-by-id send a workspace. */
export function tenantRow(row: ReturnType<typeof workspaceRow>) {
  return Object.fromEntries(Object.entries(row).filter(([key]) => key !== "role"));
}
