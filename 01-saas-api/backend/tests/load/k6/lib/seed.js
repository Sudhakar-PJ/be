/* global open */
import { SharedArray } from "k6/data";
import exec from "k6/execution";
import { SEED_FILE } from "./config.js";

// Loaded once and shared read-only between all VUs (SharedArray keeps memory flat).
const seedData = new SharedArray("seed", () => {
  let raw;
  try {
    raw = open(SEED_FILE);
  } catch (_) {
    throw new Error(
      `Seed file ${SEED_FILE} not found. Run "npm run loadtest:seed" first (see tests/load/README.md).`,
    );
  }
  return [JSON.parse(raw)];
});

export const seed = seedData[0];
export const normalTenants = seed.tenants.filter((t) => t.purpose === "normal");
export const edgeFreeTenant = seed.tenants.find((t) => t.purpose === "edge-free");
export const edgeProTenant = seed.tenants.find((t) => t.purpose === "edge-pro");

const ROLE_RANK = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };

/** All (tenant, user) pairs whose role is in `roles`, across the normal tenants. */
function pool(roles) {
  const out = [];
  for (const t of normalTenants) for (const u of t.users) if (roles.includes(u.role)) out.push({ tenant: t, user: u });
  return out;
}
const pools = {};

/**
 * Deterministically assigns this VU a user with one of `roles`. VUs spread round-robin over
 * tenants, so load is distributed like real customers rather than piling into one tenant.
 */
export function assignUser(roles) {
  const key = roles.join(",");
  if (!pools[key]) pools[key] = pool(roles);
  const list = pools[key];
  if (list.length === 0) throw new Error(`Seed has no users with roles ${key}`);
  return list[(exec.vu.idInTest - 1) % list.length];
}

export function usersWithRole(tenant, role) {
  return tenant.users.filter((u) => u.role === role);
}

export function atLeast(role, minRole) {
  return ROLE_RANK[role] >= ROLE_RANK[minRole];
}
