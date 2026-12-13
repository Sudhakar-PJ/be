import type { Project } from "@/lib/api/responses";

let serial = 0;

/** A project as the API sends it. */
export function project(overrides: Partial<Project> = {}): Project {
  serial += 1;
  const n = String(serial).padStart(4, "0");
  return {
    id: `0190c7e0-0000-7000-8000-00000000${n}`,
    name: "Platform API",
    key: `API${n.slice(-2)}`,
    description: null,
    leadId: null,
    status: "ACTIVE",
    visibility: "WORKSPACE",
    createdBy: "0190c7e0-0000-7000-8000-0000000000a1",
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    ...overrides,
  };
}

/** A workspace or project member row as the backend sends it today (snake_case). */
export function memberRow(userId: string, fullName: string, role: string) {
  return {
    user_id: userId,
    email: `${fullName.toLowerCase().replace(/\s+/g, ".")}@harborlabs.dev`,
    full_name: fullName,
    role,
    created_at: "2026-11-02T09:30:00.000Z",
  };
}
