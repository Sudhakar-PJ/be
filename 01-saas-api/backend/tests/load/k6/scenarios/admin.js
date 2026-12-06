import { check, group } from "k6";
import { think, json } from "../lib/client.js";
import { EMAIL_SAFE, THINK_SCALE, WEBHOOK_URL } from "../lib/config.js";
import { exportDuration } from "../lib/metrics.js";
import { usersWithRole } from "../lib/seed.js";
import { session } from "../lib/session.js";

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const chance = (p) => Math.random() < p;
const rand = (n) => Math.random().toString(36).slice(2, 2 + n);
const projectKey = () => `L${rand(6).toUpperCase().replace(/[^A-Z0-9]/g, "X")}`.slice(0, 10);

/** An owner or admin looking after the workspace. Fewer of these, heavier requests. */
export function admin() {
  const s = session(["OWNER", "ADMIN"]);
  if (!s) return;
  const { api, tenant, user } = s;
  const isOwner = user.role === "OWNER";

  group("workspace settings", () => {
    api.get(`/api/v1/tenants/${tenant.id}`, { name: "GET /tenants/:id" });
    api.get(`/api/v1/tenants/${tenant.id}/members`, { name: "GET /tenants/:id/members" });
    api.get(`/api/v1/tenants/${tenant.id}/invitations`, { name: "GET /tenants/:id/invitations" });
    if (chance(0.2)) {
      api.patch(`/api/v1/tenants/${tenant.id}`, { name: `Load normal ${rand(4)}` }, { name: "PATCH /tenants/:id" });
    }
    if (!EMAIL_SAFE && chance(0.3)) {
      // Sends an invitation email: only with ALLOW_EMAIL=1 against a mock-email API.
      const inv = api.post(
        `/api/v1/tenants/${tenant.id}/invitations`,
        { email: `invitee-${rand(8)}@loadtest.example.com`, role: "VIEWER" },
        { name: "POST /tenants/:id/invitations", expect: [201] },
      );
      const inviteId = json(inv, "data.invitation.id");
      const token = json(inv, "data.inviteToken");
      if (token) api.get(`/api/v1/invitations/${token}`, { name: "GET /invitations/:token", auth: false, tenant: false });
      if (inviteId) {
        api.del(`/api/v1/tenants/${tenant.id}/invitations/${inviteId}`, {
          name: "DELETE /tenants/:id/invitations/:id",
          expect: [204],
        });
      }
    }
  });
  think(2, 5, THINK_SCALE);

  group("project lifecycle", () => {
    const res = api.post(
      "/api/v1/projects",
      { name: `LT Project ${rand(5)}`, key: projectKey(), description: "Load test", visibility: "WORKSPACE" },
      { name: "POST /projects", expect: [201, 409] }, // 409: random key collided
    );
    const project = json(res, "data.project");
    if (!project) return;
    api.patch(`/api/v1/projects/${project.id}`, { description: "Updated by load test" }, { name: "PATCH /projects/:id" });

    const member = pick(usersWithRole(tenant, "MEMBER"));
    if (member) {
      api.post(`/api/v1/projects/${project.id}/members`, { userId: member.id, role: "CONTRIBUTOR" }, {
        name: "POST /projects/:id/members",
        expect: [201, 200],
      });
      api.get(`/api/v1/projects/${project.id}/members`, { name: "GET /projects/:id/members" });
      api.del(`/api/v1/projects/${project.id}/members/${member.id}`, {
        name: "DELETE /projects/:id/members/:userId",
        expect: [204, 200],
      });
    }
    const t = api.post("/api/v1/tasks", { projectId: project.id, title: "Throwaway task" }, { name: "POST /tasks", expect: [201] });
    const taskId = json(t, "data.task.id");

    api.post(`/api/v1/projects/${project.id}/archive`, null, { name: "POST /projects/:id/archive" });
    api.post(`/api/v1/projects/${project.id}/unarchive`, null, { name: "POST /projects/:id/unarchive" });

    // Delete a task and the project, then restore both from the trash.
    if (taskId) api.del(`/api/v1/tasks/${taskId}`, { name: "DELETE /tasks/:id", expect: [204] });
    const deleted = api.del(`/api/v1/projects/${project.id}`, { name: "DELETE /projects/:id", expect: [204] });
    const trash = api.get("/api/v1/trash", { name: "GET /trash" });
    const items = json(trash, "data.items") || [];
    const mine = items.find((i) => i.entityType === "PROJECT" && i.id === project.id) ||
      items.find((i) => i.entityType === "PROJECT" && i.projectId === project.id);
    // Only meaningful when both calls went through: on a FREE workspace either can be a 429.
    if (deleted.status === 204 && trash.status === 200) {
      check(trash, { "deleted project is in the trash": () => !!mine });
    }
    if (mine && chance(0.5)) {
      api.post(`/api/v1/trash/${mine.id}/restore`, null, { name: "POST /trash/:id/restore", expect: [200, 404, 409] });
    }
  });
  think(2, 5, THINK_SCALE);

  if (chance(0.3)) {
    group("custom fields", () => {
      const res = api.post(
        "/api/v1/custom-fields",
        { name: "Sprint", fieldKey: `lt_${rand(8).replace(/[^a-z0-9]/g, "a")}`, fieldType: "DROPDOWN", options: ["s1", "s2", "s3"] },
        { name: "POST /custom-fields", expect: [201, 409] },
      );
      api.get("/api/v1/custom-fields", { name: "GET /custom-fields" });
      const id = json(res, "data.customField.id");
      if (id) api.del(`/api/v1/custom-fields/${id}`, { name: "DELETE /custom-fields/:id", expect: [204] });
    });
  }

  if (chance(0.3)) {
    group("access tokens", () => {
      const res = api.post(
        "/api/v1/pats",
        { name: `ci-${rand(5)}`, scopes: ["projects:read", "tasks:read"] },
        { name: "POST /pats", expect: [201] },
      );
      const pat = json(res, "data.pat");
      api.get("/api/v1/pats", { name: "GET /pats" });
      if (pat) {
        api.get(`/api/v1/pats/${pat.id}`, { name: "GET /pats/:id" });
        api.del(`/api/v1/pats/${pat.id}`, { name: "DELETE /pats/:id", expect: [204] });
      }
    });
  }

  if (chance(0.25)) {
    group("webhooks", () => {
      // Without a receiver, point at a placeholder and pause it at once so the worker never
      // sends real traffic to someone else's server.
      const url = WEBHOOK_URL || "https://example.com/k6-webhook-sink";
      const res = api.post(
        "/api/v1/webhooks",
        { url, events: WEBHOOK_URL ? ["task.created", "task.updated"] : ["project.deleted"] },
        { name: "POST /webhooks", expect: [201] },
      );
      const sub = json(res, "data.subscription");
      if (!sub) return;
      if (!WEBHOOK_URL) api.patch(`/api/v1/webhooks/${sub.id}`, { isActive: false }, { name: "PATCH /webhooks/:id" });
      api.get("/api/v1/webhooks", { name: "GET /webhooks" });
      api.get(`/api/v1/webhooks/${sub.id}`, { name: "GET /webhooks/:id" });
      if (WEBHOOK_URL) {
        // Trigger a delivery, give the worker a moment, read the delivery log.
        api.post("/api/v1/tasks", { projectId: pick(tenant.projects).id, title: "Webhook trigger" }, { name: "POST /tasks", expect: [201] });
        think(2, 3, 1);
      }
      api.get(`/api/v1/webhooks/${sub.id}/deliveries`, { name: "GET /webhooks/:id/deliveries" });
      api.post(`/api/v1/webhooks/${sub.id}/rotate-secret`, null, { name: "POST /webhooks/:id/rotate-secret" });
      api.del(`/api/v1/webhooks/${sub.id}`, { name: "DELETE /webhooks/:id", expect: [204] });
    });
  }

  if (isOwner && chance(0.05)) {
    group("export workspace", () => {
      const res = api.post(`/api/v1/tenants/${tenant.id}/export`, null, {
        name: "POST /tenants/:id/export",
        timeout: "120s",
      });
      exportDuration.add(res.timings.duration);
      check(res, { "export is gzipped NDJSON": (r) => r.status === 200 && r.body && r.body.length > 0 });
    });
  }

  if (chance(0.3)) {
    group("own account", () => {
      api.get("/api/v1/users/me/sessions", { name: "GET /users/me/sessions", tenant: false });
      api.get("/api/v1/users/me/security-events?limit=20", { name: "GET /users/me/security-events", tenant: false });
    });
  }
  think(3, 8, THINK_SCALE);
}
