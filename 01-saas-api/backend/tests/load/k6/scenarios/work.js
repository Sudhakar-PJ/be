import { check, group } from "k6";
import { think, json } from "../lib/client.js";
import { EMAIL_SAFE, THINK_SCALE } from "../lib/config.js";
import { idempotentReplays, journeyFailures, occConflicts } from "../lib/metrics.js";
import { session } from "../lib/session.js";

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const chance = (p) => Math.random() < p;
const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });

const FLOW = { BACKLOG: "TODO", TODO: "IN_PROGRESS", IN_PROGRESS: "IN_REVIEW", IN_REVIEW: "DONE", DONE: "DONE" };

/**
 * PATCH with optimistic locking, like a real client: on 409/412 (someone else saved first),
 * reload the task and re-apply the change. Returns the updated task or null.
 */
function updateTask(api, taskId, version, changes, useIfMatch) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const opts = { name: "PATCH /tasks/:id", expect: [200, 404, 409, 412] };
    let body = { ...changes, version };
    if (useIfMatch) {
      opts.headers = { "If-Match": `"v${version}"` };
      body = { ...changes };
    }
    const res = api.patch(`/api/v1/tasks/${taskId}`, body, opts);
    if (res.status === 200) return json(res, "data.task");
    if (res.status === 404) return null;
    occConflicts.add(1);
    const fresh = api.get(`/api/v1/tasks/${taskId}`, { name: "GET /tasks/:id", expect: [200, 404] });
    if (fresh.status !== 200) return null;
    version = json(fresh, "data.task.version");
  }
  return null;
}

/** A team member planning and moving work along. */
export function work() {
  const s = session(["MEMBER"]);
  if (!s) return;
  const { api, tenant, user } = s;
  const project = pick(tenant.projects);

  let task;
  group("create task", () => {
    const key = uuid();
    const body = {
      projectId: project.id,
      title: `LT ${pick(["Fix", "Add", "Improve", "Investigate"])} ${pick(["login", "export", "search", "billing"])} ${Date.now() % 100000}`,
      description: "Created by the k6 load test.",
      priority: pick(["URGENT", "HIGH", "MEDIUM", "LOW"]),
      issueType: pick(["TASK", "TASK", "BUG"]),
      customFieldValues: { env: pick(["dev", "staging", "prod"]), points: 1 + Math.floor(Math.random() * 8) },
    };
    if (!EMAIL_SAFE && chance(0.3)) body.assigneeId = user.id; // sends a task-assigned email
    const res = api.post("/api/v1/tasks", body, {
      name: "POST /tasks",
      expect: [201],
      headers: { "Idempotency-Key": key },
    });
    task = json(res, "data.task");

    // A flaky mobile network: the client never saw the response and retries with the same
    // key. The API must replay the first result, not create a duplicate.
    if (task && chance(0.15)) {
      const retry = api.post("/api/v1/tasks", body, {
        name: "POST /tasks (retry, same Idempotency-Key)",
        expect: [201],
        headers: { "Idempotency-Key": key },
      });
      const replayed = retry.headers["X-Cache-Lookup"] === "HIT-IDEMPOTENT";
      if (replayed) idempotentReplays.add(1);
      check(retry, {
        "retry is replayed, not duplicated": () => replayed && json(retry, "data.task.id") === task.id,
      });
    }
  });
  if (!task) {
    journeyFailures.add(1, { reason: "create task failed" });
    return;
  }
  think(2, 5, THINK_SCALE);

  group("edit task", () => {
    let current = updateTask(api, task.id, task.version, { description: "Steps to reproduce: …" }, false);
    if (!current) return;
    think(1, 3, THINK_SCALE);
    // Move it along the board, half the time via If-Match like a cache-aware client.
    current = updateTask(api, task.id, current.version, { status: FLOW[current.status] || "TODO" }, chance(0.5)) || current;
    if (chance(0.4)) {
      updateTask(api, task.id, current.version, { customFieldValues: { env: "prod" }, estimatedHours: 3 }, false);
    }
  });
  think(2, 5, THINK_SCALE);

  // Work on an existing (seeded) task too: this is where concurrent edits collide.
  if (chance(0.5)) {
    group("edit shared task", () => {
      const id = pick(project.taskIds);
      const res = api.get(`/api/v1/tasks/${id}`, { name: "GET /tasks/:id", expect: [200, 404] });
      if (res.status !== 200) return;
      const t = json(res, "data.task");
      updateTask(api, id, t.version, { priority: pick(["URGENT", "HIGH", "MEDIUM", "LOW"]) }, chance(0.5));
    });
    think(1, 4, THINK_SCALE);
  }

  if (chance(0.3)) {
    group("link and split", () => {
      const target = pick(project.taskIds);
      const rel = api.post(
        `/api/v1/tasks/${task.id}/relations`,
        { targetTaskId: target, relationType: pick(["RELATES_TO", "BLOCKS", "DUPLICATES"]) },
        // 400/409: duplicate link or a cycle of BLOCKS: valid business rejections.
        { name: "POST /tasks/:id/relations", expect: [201, 400, 404, 409] },
      );
      const relationId = json(rel, "data.relation.id");
      if (relationId && chance(0.5)) {
        api.del(`/api/v1/tasks/${task.id}/relations/${relationId}`, {
          name: "DELETE /tasks/:id/relations/:id",
          expect: [204, 404],
        });
      }
      api.post(
        "/api/v1/tasks",
        { projectId: project.id, title: `Subtask of ${task.title}`.slice(0, 200), issueType: "SUBTASK", parentTaskId: task.id },
        { name: "POST /tasks (subtask)", expect: [201] },
      );
      api.get(`/api/v1/tasks/${task.id}/subtasks`, { name: "GET /tasks/:id/subtasks" });
    });
  }
  think(2, 6, THINK_SCALE);
}
