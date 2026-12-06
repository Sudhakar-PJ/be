import { check, group } from "k6";
import { think, json } from "../lib/client.js";
import { THINK_SCALE } from "../lib/config.js";
import { journeyFailures } from "../lib/metrics.js";
import { session } from "../lib/session.js";

const STATUSES = ["BACKLOG", "TODO", "IN_PROGRESS", "IN_REVIEW", "DONE"];
const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW"];
const WORDS = ["login", "billing", "dashboard", "export", "search", "invoice", "api", "cache"];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const chance = (p) => Math.random() < p;

/**
 * A member or viewer working through the app: the board, filters, a task's details.
 * Most real traffic looks like this (reads, with pauses while the person reads).
 */
export function browse() {
  const s = session(["MEMBER", "VIEWER"]);
  if (!s) return;
  const { api, tenant } = s;

  group("open app", () => {
    api.get("/api/v1/users/me", { name: "GET /users/me", tenant: false });
    api.get("/api/v1/tenants", { name: "GET /tenants", tenant: false });
    if (chance(0.3)) api.get(`/api/v1/tenants/${tenant.id}`, { name: "GET /tenants/:id" });
  });
  think(1, 3, THINK_SCALE);

  let projectId;
  group("projects", () => {
    const res = api.get("/api/v1/projects?limit=20", { name: "GET /projects" });
    const projects = json(res, "data.projects") || [];
    projectId = projects.length ? pick(projects).id : tenant.projects[0].id;
    if (chance(0.4)) api.get(`/api/v1/projects/${projectId}`, { name: "GET /projects/:id" });
    if (chance(0.15)) api.get(`/api/v1/projects/${projectId}/members`, { name: "GET /projects/:id/members" });
    if (chance(0.15)) api.get(`/api/v1/custom-fields?projectId=${projectId}`, { name: "GET /custom-fields" });
  });
  think(1, 3, THINK_SCALE);

  let tasks = [];
  group("board", () => {
    const res = api.get(`/api/v1/tasks?projectId=${projectId}&limit=25`, { name: "GET /tasks" });
    tasks = json(res, "data.items") || [];
    check(res, { "board lists tasks": () => Array.isArray(tasks) });

    // Next page via keyset cursor.
    const cursor = json(res, "data.pageInfo.endCursor");
    if (cursor && chance(0.35)) {
      api.get(`/api/v1/tasks?projectId=${projectId}&limit=25&cursor=${encodeURIComponent(cursor)}`, {
        name: "GET /tasks (page 2)",
      });
    }
    // Filters people actually use.
    if (chance(0.4)) {
      api.get(`/api/v1/tasks?projectId=${projectId}&status=${pick(STATUSES)}&priority=${pick(PRIORITIES)}`, {
        name: "GET /tasks (filtered)",
      });
    }
    if (chance(0.2)) {
      api.get(`/api/v1/tasks?search=${pick(WORDS)}&limit=20`, { name: "GET /tasks (search)" });
    }
    if (chance(0.15)) {
      const filter = encodeURIComponent(JSON.stringify({ env: pick(["dev", "staging", "prod"]) }));
      api.get(`/api/v1/tasks?projectId=${projectId}&customField=${filter}`, {
        name: "GET /tasks (custom field filter)",
      });
    }
    if (chance(0.1)) {
      const due = new Date(Date.now() + 7 * 86400e3).toISOString();
      api.get(`/api/v1/tasks?dueBefore=${encodeURIComponent(due)}&limit=20`, { name: "GET /tasks (due soon)" });
    }
  });
  think(2, 5, THINK_SCALE);

  if (tasks.length === 0) {
    journeyFailures.add(1, { reason: "no tasks to open" });
    return;
  }
  group("task detail", () => {
    const task = pick(tasks);
    const res = api.get(`/api/v1/tasks/${task.id}`, { name: "GET /tasks/:id", expect: [200, 404] });
    if (res.status === 200) {
      check(res, { "task detail has ETag": (r) => /^"v\d+"$/.test(r.headers.Etag || r.headers.ETag || "") });
    }
    if (chance(0.5)) api.get(`/api/v1/tasks/${task.id}/activity?limit=20`, { name: "GET /tasks/:id/activity", expect: [200, 404] });
    if (chance(0.3)) api.get(`/api/v1/tasks/${task.id}/relations`, { name: "GET /tasks/:id/relations", expect: [200, 404] });
    if (chance(0.2)) api.get(`/api/v1/tasks/${task.id}/subtasks`, { name: "GET /tasks/:id/subtasks", expect: [200, 404] });
  });
  think(2, 6, THINK_SCALE);

  if (chance(0.1)) {
    group("people", () => {
      api.get(`/api/v1/tenants/${tenant.id}/members`, { name: "GET /tenants/:id/members" });
    });
  }
}
