import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { outboxRelayService } from "../../src/services/outbox-relay.service";

interface AuditRow {
  action: string;
  resource_id: string | null;
  payload: Record<string, unknown>;
}

/**
 * Backend gaps (tasks & projects): several assignees in one filter, custom-field options
 * ORed within a field, and audit entries that name the project or task they're about.
 */
describe("Task filters (assignee list, customFieldAny) and audit names", { timeout: 60000 }, () => {
  const password = "StrongPassword123!";
  const suffix = Date.now();
  const tenantId = uuidv7();

  let adminId: string;
  let adminToken: string;
  let aliceId: string;
  let bobId: string;
  let projectId: string;
  let projectKey: string;
  const ids: Record<string, string> = {};

  const api = (method: "get" | "post" | "delete", url: string) => {
    const agent = request(app);
    return agent[method](url)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId);
  };

  const listIds = async (query: string): Promise<string[]> => {
    const res = await api("get", `/api/v1/tasks?projectId=${projectId}&limit=100&${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data.items as { id: string }[]).map((t) => t.id).sort();
  };
  const idsOf = (...names: string[]) => names.map((n) => ids[n]!).sort();
  const cfAny = (value: unknown) =>
    `customFieldAny=${encodeURIComponent(typeof value === "string" ? value : JSON.stringify(value))}`;

  async function auditRows(action: string): Promise<AuditRow[]> {
    await outboxRelayService.trigger();
    return withTenantTransaction(tenantId, async (client) => {
      const res = await client.query<AuditRow>(
        `SELECT action, resource_id, payload FROM audit_logs
         WHERE tenant_id = $1 AND action = $2 ORDER BY seq`,
        [tenantId, action],
      );
      return res.rows;
    });
  }

  beforeAll(async () => {
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Filters Co', $2)`, [
      tenantId,
      `filters-co-${suffix}`,
    ]);
    const signup = (name: string) =>
      request(app)
        .post("/api/v1/auth/signup")
        .send({ email: `tf_${name}_${suffix}@example.com`, password, fullName: `TF ${name}` });
    const [a, al, b] = await Promise.all([signup("admin"), signup("alice"), signup("bob")]);
    adminId = a.body.data.user.id as string;
    adminToken = a.body.data.accessToken as string;
    aliceId = al.body.data.user.id as string;
    bobId = b.body.data.user.id as string;
    await pool.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role)
       VALUES ($1, $2, 'ADMIN'), ($1, $3, 'MEMBER'), ($1, $4, 'MEMBER')`,
      [tenantId, adminId, aliceId, bobId],
    );

    projectKey = "TFLT";
    const proj = await api("post", "/api/v1/projects").send({ name: "Filters", key: projectKey });
    expect(proj.status).toBe(201);
    projectId = proj.body.data.project.id as string;
    projectKey = proj.body.data.project.key as string;

    for (const field of [
      { fieldKey: "size", name: "Size", fieldType: "DROPDOWN", options: ["S", "M", "L"] },
      {
        fieldKey: "regions",
        name: "Regions",
        fieldType: "MULTI_SELECT",
        options: ["us", "eu", "apac"],
      },
    ]) {
      const res = await api("post", "/api/v1/custom-fields").send({ projectId, ...field });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }

    const tasks: [string, Record<string, unknown>][] = [
      ["mine", { assigneeId: adminId, customFieldValues: { size: "S", regions: ["us"] } }],
      ["alice", { assigneeId: aliceId, customFieldValues: { size: "M", regions: ["eu", "apac"] } }],
      ["bob", { assigneeId: bobId, customFieldValues: { size: "L", regions: ["apac"] } }],
      ["nobody", { customFieldValues: { size: "M" } }],
    ];
    for (const [name, body] of tasks) {
      const res = await api("post", "/api/v1/tasks").send({
        projectId,
        title: `Task ${name}`,
        ...body,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      ids[name] = res.body.data.task.id as string;
    }
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.query("DELETE FROM users WHERE id IN ($1, $2, $3)", [adminId, aliceId, bobId]);
  });

  describe("assignee takes several values", () => {
    it("keeps the single-value forms working", async () => {
      expect(await listIds("assignee=me")).toEqual(idsOf("mine"));
      expect(await listIds("assignee=unassigned")).toEqual(idsOf("nobody"));
      expect(await listIds(`assignee=${aliceId}`)).toEqual(idsOf("alice"));
    });

    it("matches any of a comma list, mixing me, unassigned and user IDs", async () => {
      expect(await listIds(`assignee=${aliceId},${bobId}`)).toEqual(idsOf("alice", "bob"));
      expect(await listIds(`assignee=me,unassigned`)).toEqual(idsOf("mine", "nobody"));
      expect(await listIds(`assignee=unassigned,${bobId.toUpperCase()}`)).toEqual(
        idsOf("bob", "nobody"),
      );
    });

    it("ignores duplicates and spaces in the list", async () => {
      expect(await listIds(`assignee=${aliceId},%20me,${aliceId}`)).toEqual(idsOf("alice", "mine"));
    });

    it("is a comma list only: a repeated parameter keeps its last value (hpp)", async () => {
      expect(await listIds(`assignee=${aliceId}&assignee=${bobId}`)).toEqual(idsOf("bob"));
    });

    it("rejects a bad value or an empty list", async () => {
      for (const bad of ["me,someone", ",", "not-a-uuid"]) {
        const res = await api("get", `/api/v1/tasks?assignee=${bad}`);
        expect(res.status, bad).toBe(422);
      }
      const many = Array.from({ length: 51 }, () => uuidv7()).join(",");
      expect((await api("get", `/api/v1/tasks?assignee=${many}`)).status).toBe(422);
    });

    it("filters the board by several assignees", async () => {
      const res = await api(
        "get",
        `/api/v1/tasks/board?projectId=${projectId}&assignee=${bobId},unassigned`,
      );
      expect(res.status).toBe(200);
      const all = (res.body.data.columns as { items: { id: string }[] }[])
        .flatMap((c) => c.items.map((t) => t.id))
        .sort();
      expect(all).toEqual(idsOf("bob", "nobody"));
    });
  });

  describe("customFieldAny ORs options within a field", () => {
    it("matches a dropdown holding any of the options", async () => {
      expect(await listIds(cfAny({ size: ["S", "L"] }))).toEqual(idsOf("mine", "bob"));
      expect(await listIds(cfAny({ size: ["M"] }))).toEqual(idsOf("alice", "nobody"));
    });

    it("matches a multi-select holding any of the options", async () => {
      expect(await listIds(cfAny({ regions: ["us", "eu"] }))).toEqual(idsOf("mine", "alice"));
      expect(await listIds(cfAny({ regions: ["apac"] }))).toEqual(idsOf("alice", "bob"));
    });

    it("ANDs across fields, and with customField and the other filters", async () => {
      expect(await listIds(cfAny({ size: ["M", "L"], regions: ["apac"] }))).toEqual(
        idsOf("alice", "bob"),
      );
      expect(await listIds(cfAny({ size: ["S", "M"], regions: ["eu", "us"] }))).toEqual(
        idsOf("mine", "alice"),
      );
      const both = `${cfAny({ size: ["M", "L"] })}&customField=${encodeURIComponent(
        JSON.stringify({ regions: ["eu"] }),
      )}`;
      expect(await listIds(both)).toEqual(idsOf("alice"));
      expect(await listIds(`${cfAny({ size: ["M"] })}&assignee=unassigned`)).toEqual(
        idsOf("nobody"),
      );
    });

    it("rejects malformed values", async () => {
      for (const bad of [
        "nope",
        "[]",
        "{}",
        JSON.stringify({ size: "S" }),
        JSON.stringify({ size: [] }),
        JSON.stringify({ size: [{ a: 1 }] }),
        JSON.stringify({ size: Array.from({ length: 21 }, (_, i) => `o${String(i)}`) }),
        JSON.stringify(
          Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`f${String(i)}`, ["x"]])),
        ),
      ]) {
        const res = await api("get", `/api/v1/tasks?${cfAny(bad)}`);
        expect(res.status, bad).toBe(422);
      }
    });

    it("has a GIN index on custom_field_values (migration 036)", async () => {
      const res = await pool.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE tablename = 'tasks'
           AND indexname = 'idx_tasks_custom_field_values_gin'`,
      );
      expect(res.rows[0]?.indexdef).toMatch(/gin \(custom_field_values jsonb_path_ops\)/i);
    });
  });

  describe("audit entries name what they're about", () => {
    it("task.relation_added and task.relation_removed carry both task keys and the other title", async () => {
      const add = await api("post", `/api/v1/tasks/${ids.alice!}/relations`).send({
        targetTaskId: ids.bob,
        relationType: "RELATES_TO",
      });
      expect(add.status, JSON.stringify(add.body)).toBe(201);
      const relationId = add.body.data.relation.id as string;

      // Removed from the other end: "other" is then the source task.
      const del = await api("delete", `/api/v1/tasks/${ids.bob!}/relations/${relationId}`);
      expect(del.status).toBe(204);

      const tasks = await api("get", `/api/v1/tasks?projectId=${projectId}&limit=100`);
      const num = (id: string) =>
        (tasks.body.data.items as { id: string; number: number }[]).find((t) => t.id === id)!
          .number;
      const aliceKey = `${projectKey}-${String(num(ids.alice!))}`;
      const bobKey = `${projectKey}-${String(num(ids.bob!))}`;

      const [added] = await auditRows("task.relation_added");
      expect(added?.payload).toMatchObject({
        relationId,
        relationType: "RELATES_TO",
        targetTaskId: ids.bob,
        taskKey: aliceKey,
        otherTaskKey: bobKey,
        otherTitle: "Task bob",
      });
      const [removed] = await auditRows("task.relation_removed");
      expect(removed?.resource_id).toBe(ids.bob);
      expect(removed?.payload).toMatchObject({
        relationId,
        taskKey: bobKey,
        otherTaskKey: aliceKey,
        otherTitle: "Task alice",
      });
    });

    it("task.deleted carries the task key and title", async () => {
      const task = await api("get", `/api/v1/tasks/${ids.nobody!}`);
      const res = await api("delete", `/api/v1/tasks/${ids.nobody!}`);
      expect(res.status).toBe(204);
      const [row] = await auditRows("task.deleted");
      expect(row?.resource_id).toBe(ids.nobody);
      expect(row?.payload).toEqual({
        taskKey: `${projectKey}-${String(task.body.data.task.number as number)}`,
        title: "Task nobody",
      });
    });

    it("project.archived, project.unarchived and project.deleted carry its name and key", async () => {
      expect((await api("post", `/api/v1/projects/${projectId}/archive`)).status).toBe(200);
      expect((await api("post", `/api/v1/projects/${projectId}/unarchive`)).status).toBe(200);
      expect((await api("delete", `/api/v1/projects/${projectId}`)).status).toBe(204);
      for (const action of ["project.archived", "project.unarchived", "project.deleted"]) {
        const [row] = await auditRows(action);
        expect(row?.resource_id, action).toBe(projectId);
        expect(row?.payload, action).toEqual({ projectName: "Filters", projectKey });
      }
    });
  });
});
