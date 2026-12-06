import { check, group } from "k6";
import exec from "k6/execution";
import { Api, json } from "../lib/client.js";
import { normalTenants, seed, usersWithRole } from "../lib/seed.js";

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const chance = (p) => Math.random() < p;

/**
 * setup(): an admin per tenant creates a scoped personal access token for a "CI script".
 * Tokens expire after a day and teardown revokes them.
 */
export function createIntegrationTokens(maxTenants) {
  const out = [];
  normalTenants.slice(0, maxTenants).forEach((tenant, i) => {
    const adminUser = usersWithRole(tenant, "ADMIN")[0] || usersWithRole(tenant, "OWNER")[0];
    const api = new Api({ ipSeed: 60000 + i, userAgent: "k6-setup" });
    api.tenantId = tenant.id;
    if (!api.login(adminUser.email, seed.password)) return;
    const res = api.post(
      "/api/v1/pats",
      {
        name: `k6-ci-${seed.run}-${i}`,
        scopes: ["projects:read", "tasks:read", "tasks:write"],
        expiresAt: new Date(Date.now() + 86400e3).toISOString(),
      },
      { name: "POST /pats", expect: [201] },
    );
    const pat = json(res, "data.pat");
    if (pat && pat.rawToken) {
      out.push({ tenantId: tenant.id, token: pat.rawToken, patId: pat.id, admin: adminUser.email, projects: tenant.projects });
    }
  });
  return out;
}

export function revokeIntegrationTokens(tokens) {
  tokens.forEach((t, i) => {
    const api = new Api({ ipSeed: 61000 + i, userAgent: "k6-teardown" });
    api.tenantId = t.tenantId;
    if (api.login(t.admin, seed.password)) {
      api.del(`/api/v1/pats/${t.patId}`, { name: "DELETE /pats/:id", expect: [204, 404] });
    }
  });
}

/** A CI job / sync script polling the API with a personal access token. */
export function integrations(data) {
  const tokens = data.integrationTokens || [];
  if (tokens.length === 0) return;
  const t = tokens[exec.vu.idInTest % tokens.length];
  const api = new Api({ ipSeed: 70000 + (exec.vu.idInTest % tokens.length), userAgent: "ci-sync/1.0" });
  api.token = t.token;
  api.tenantId = t.tenantId;
  const project = pick(t.projects);

  group("sync", () => {
    api.get("/api/v1/projects?limit=100", { name: "GET /projects (PAT)" });
    const res = api.get(`/api/v1/tasks?projectId=${project.id}&limit=100`, { name: "GET /tasks (PAT)" });
    const items = json(res, "data.items") || [];
    if (items.length && chance(0.2)) {
      const task = pick(items);
      api.patch(`/api/v1/tasks/${task.id}`, { version: task.version, estimatedHours: 1 + Math.floor(Math.random() * 10) }, {
        name: "PATCH /tasks/:id (PAT)",
        expect: [200, 404, 409],
      });
    }
  });

  // A misconfigured script trying something outside its scopes: must be 403, never 2xx/5xx.
  if (chance(0.05)) {
    const res = api.post("/api/v1/projects", { name: "Nope", key: "NOPE" }, { name: "POST /projects (PAT, no scope)", expect: [403] });
    check(res, { "PAT without projects:write is refused": (r) => r.status === 403 });
  }
}
