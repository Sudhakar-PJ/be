/* eslint-disable no-console */
/**
 * Seeds data for the k6 load test (tests/load) and writes tests/load/.seed.json.
 *
 *   npm run loadtest:seed                      # defaults: 10 tenants x 8 users
 *   LT_TENANTS=30 LT_USERS=10 npm run loadtest:seed
 *   npm run loadtest:seed -- --cleanup         # delete everything a previous seed created
 *
 * Workspaces, projects, custom fields and tasks are created through the app's own services
 * (same audit entries, outbox events and row-level security as real requests). Users and
 * memberships are inserted directly: going through signup would send welcome/verification
 * emails and hit the per-IP signup limit. Nothing here sends email (tasks have no assignee,
 * no invitations are created).
 *
 * Safety: refuses NODE_ENV=production, and asks for --yes when the database isn't local.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { uuidv7 } from "uuidv7";
import { pool } from "../src/config/database";
import { env } from "../src/config/env";
import { redis } from "../src/config/redis";
import { hashPassword } from "../src/lib/crypto";
import { asyncLocalStorage } from "../src/lib/context";
import { outboxRelayService } from "../src/services/outbox-relay.service";
import { customFieldService } from "../src/modules/custom-fields/custom-field.service";
import { projectService } from "../src/modules/projects/project.service";
import { taskService } from "../src/modules/tasks/task.service";
import { tenantService } from "../src/modules/tenants/tenant.service";
import { type TenantRole } from "../src/types/express";

const EMAIL_DOMAIN = "loadtest.example.com"; // example.com is reserved: never deliverable
const SLUG_PREFIX = "lt-";
const OUT_FILE = path.resolve(__dirname, "../tests/load/.seed.json");

const cfg = {
  tenants: Number(process.env.LT_TENANTS ?? 10),
  usersPerTenant: Math.max(4, Number(process.env.LT_USERS ?? 8)),
  projectsPerTenant: Number(process.env.LT_PROJECTS ?? 3),
  tasksPerProject: Number(process.env.LT_TASKS ?? 40),
  /** Share of normal tenants on the FREE plan (60 req/min per tenant); the rest are PRO. */
  freeShare: Number(process.env.LT_FREE_SHARE ?? 0.2),
  /** Workspaces seeded at once. Each also runs its projects in parallel: keep
   *  LT_PARALLEL x LT_PROJECTS below DATABASE_POOL_MAX. */
  parallel: Math.max(1, Number(process.env.LT_PARALLEL ?? 4)),
  password: process.env.LT_PASSWORD ?? "LoadTest-Passw0rd!",
};

const STATUSES = ["BACKLOG", "TODO", "IN_PROGRESS", "IN_REVIEW", "DONE"] as const;
const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW"] as const;
const TYPES = ["TASK", "TASK", "TASK", "BUG", "EPIC"] as const;
const ENVS = ["dev", "staging", "prod"];
const WORDS = [
  "login",
  "billing",
  "dashboard",
  "export",
  "search",
  "invoice",
  "onboarding",
  "api",
  "mobile",
  "report",
  "cache",
  "webhook",
  "profile",
  "settings",
  "upload",
  "audit",
];

interface SeedUser {
  id: string;
  email: string;
  role: TenantRole;
}
interface SeedProject {
  id: string;
  key: string;
  taskIds: string[];
}
interface SeedTenant {
  id: string;
  slug: string;
  plan: "FREE" | "PRO";
  purpose: "normal" | "edge-free" | "edge-pro";
  users: SeedUser[];
  projects: SeedProject[];
}

const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]!;

function asUser<T>(userId: string, tenantId: string | undefined, fn: () => Promise<T>) {
  return asyncLocalStorage.run(
    { correlationId: randomUUID(), userId, tenantId, tenantRole: "OWNER", authType: "JWT" },
    fn,
  );
}

async function inPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (i < items.length) await fn(items[i++]!);
    }),
  );
}

// The seed never relays outbox events itself: it may run on a laptop whose REDIS_URL points
// at a different Redis than the target environment's worker. The worker polling the target
// database relays them (staging: the Railway worker; local: npx tsx src/jobs/worker.ts).
outboxRelayService.kick = () => undefined;

function assertSafeTarget(): void {
  if (env.NODE_ENV === "production") {
    throw new Error("Refusing to seed load-test data with NODE_ENV=production.");
  }
  const host = new URL(env.DATABASE_URL).hostname;
  const local = ["localhost", "127.0.0.1", "::1", "postgres"].includes(host);
  if (!local && !process.argv.includes("--yes")) {
    throw new Error(
      `DATABASE_URL points at '${host}', not a local database. Re-run with --yes if this is ` +
        "really a staging database you want to fill with load-test data.",
    );
  }
}

async function cleanup(): Promise<void> {
  const tenants = await pool.query<{ id: string }>(`SELECT id FROM tenants WHERE slug LIKE $1`, [
    `${SLUG_PREFIX}%`,
  ]);
  for (const { id } of tenants.rows) {
    await pool.query(`DELETE FROM tenants WHERE id = $1`, [id]);
  }
  const users = await pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
  console.log(`🧹 Removed ${tenants.rowCount} load-test workspaces and ${users.rowCount} users.`);
  if (fs.existsSync(OUT_FILE)) fs.unlinkSync(OUT_FILE);
}

async function createUsers(run: string, count: number, passwordHash: string) {
  const users: { id: string; email: string }[] = [];
  for (let n = 0; n < count; n++) {
    const id = uuidv7();
    const email = `lt-${run}-${n}@${EMAIL_DOMAIN}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, full_name, is_verified)
       VALUES ($1, $2, $3, $4, TRUE)`,
      [id, email, passwordHash, `Load User ${run}-${n}`],
    );
    users.push({ id, email });
  }
  return users;
}

async function createTenant(
  run: string,
  index: number,
  purpose: SeedTenant["purpose"],
  plan: SeedTenant["plan"],
  members: { id: string; email: string }[],
): Promise<SeedTenant> {
  const owner = members[0]!;
  const slug = `${SLUG_PREFIX}${run}-${purpose}-${index}`;
  const tenant = await asUser(owner.id, undefined, () =>
    tenantService.createWorkspace(owner.id, { name: `Load ${purpose} ${index}`, slug }),
  );
  await pool.query(`UPDATE tenants SET plan = $2 WHERE id = $1`, [tenant.id, plan]);

  // Role mix: 1 owner, 1 admin, ~60% members, the rest viewers.
  const users: SeedUser[] = [{ ...owner, role: "OWNER" }];
  members.slice(1).forEach((u, i) => {
    const role: TenantRole =
      i === 0 ? "ADMIN" : i <= Math.ceil((members.length - 2) * 0.6) ? "MEMBER" : "VIEWER";
    users.push({ ...u, role });
  });
  for (const u of users.slice(1)) {
    await pool.query(`INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [
      tenant.id,
      u.id,
      u.role,
    ]);
  }

  const projects: SeedProject[] = [];
  const projectCount = purpose === "normal" ? cfg.projectsPerTenant : 1;
  const taskCount = purpose === "normal" ? cfg.tasksPerProject : 10;

  await asUser(owner.id, tenant.id, async () => {
    await customFieldService.createDefinition(
      tenant.id,
      { name: "Customer", fieldKey: "customer", fieldType: "TEXT", isRequired: false },
      owner.id,
    );
    // Projects in parallel, tasks within a project one at a time: creating a task locks its
    // project row (FOR UPDATE), so parallel creates in one project only queue on that lock,
    // and far from the database (e.g. seeding a US database from India) the queue outlasts
    // the 10s statement timeout.
    const projectIndexes = Array.from({ length: projectCount }, (_, p) => p);
    await inPool(projectIndexes, projectCount, async (p) => {
      const key = `P${index}${p}`.slice(0, 10);
      const project = await projectService.createProject(tenant.id, owner.id, {
        name: `Project ${p + 1}`,
        key,
        description: "Seeded for load testing",
        visibility: "WORKSPACE",
      });
      await customFieldService.createDefinition(
        tenant.id,
        {
          projectId: project.id,
          name: "Environment",
          fieldKey: "env",
          fieldType: "DROPDOWN",
          options: ENVS,
          isRequired: false,
        },
        owner.id,
      );
      await customFieldService.createDefinition(
        tenant.id,
        {
          projectId: project.id,
          name: "Points",
          fieldKey: "points",
          fieldType: "NUMBER",
          isRequired: false,
        },
        owner.id,
      );
      const taskIds: string[] = [];
      await inPool(
        Array.from({ length: taskCount }, (_, t) => t),
        1,
        async (t) => {
          const task = await taskService.createTask(tenant.id, owner.id, {
            projectId: project.id,
            title: `${pick(WORDS)} ${pick(WORDS)} #${t}`,
            description: `Seeded task about ${pick(WORDS)} and ${pick(WORDS)}.`,
            status: pick(STATUSES),
            priority: pick(PRIORITIES),
            issueType: pick(TYPES),
            customFieldValues: { env: pick(ENVS), points: 1 + Math.floor(Math.random() * 8) },
          });
          taskIds.push(task.id);
        },
      );
      projects.push({ id: project.id, key, taskIds });
    });
  });

  return { id: tenant.id, slug, plan, purpose, users, projects };
}

async function main(): Promise<void> {
  assertSafeTarget();
  if (process.argv.includes("--cleanup")) {
    await cleanup();
    return;
  }

  const run = Date.now().toString(36);
  console.log(
    `🌱 Seeding run ${run}: ${cfg.tenants} tenants x ${cfg.usersPerTenant} users, ` +
      `${cfg.projectsPerTenant} projects x ${cfg.tasksPerProject} tasks each (+2 edge-case tenants)`,
  );
  // One Argon2 hash for every seeded user (same password): seeding stays fast.
  const passwordHash = await hashPassword(cfg.password);

  // Workspaces are independent, so several are seeded at once (each runs its projects in
  // parallel too: up to LT_PARALLEL x projects connections, kept under the pool size).
  type Job = {
    index: number;
    purpose: SeedTenant["purpose"];
    plan: SeedTenant["plan"];
    tag: string;
    users: number;
  };
  const freeCount = Math.round(cfg.tenants * cfg.freeShare);
  const jobs: Job[] = [
    ...Array.from({ length: cfg.tenants }, (_, i): Job => ({
      index: i,
      purpose: "normal",
      plan: i < freeCount ? "FREE" : "PRO",
      tag: `t${i}`,
      users: cfg.usersPerTenant,
    })),
    // Dedicated tenants for edge-case checks, so normal traffic never skews them.
    { index: 0, purpose: "edge-free", plan: "FREE", tag: "ef", users: 4 },
    { index: 0, purpose: "edge-pro", plan: "PRO", tag: "ep", users: 4 },
  ];
  const tenants: SeedTenant[] = [];
  await inPool(jobs, cfg.parallel, async (job) => {
    const members = await createUsers(`${run}-${job.tag}`, job.users, passwordHash);
    tenants.push(await createTenant(run, job.index, job.purpose, job.plan, members));
    console.log(`  workspace ${tenants.length}/${jobs.length} done (${job.purpose})`);
  });

  fs.writeFileSync(
    OUT_FILE,
    JSON.stringify({ run, createdAt: new Date().toISOString(), password: cfg.password, tenants }),
  );
  const users = tenants.reduce((n, t) => n + t.users.length, 0);
  const tasks = tenants.reduce(
    (n, t) => n + t.projects.reduce((m, p) => m + p.taskIds.length, 0),
    0,
  );
  console.log(`\n✅ ${tenants.length} tenants, ${users} users, ${tasks} tasks → ${OUT_FILE}`);
}

main()
  .catch((err: unknown) => {
    console.error("❌", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => undefined);
    redis.disconnect();
    // Don't wait on any connections services may have opened.
    setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
  });
