import { check, group } from "k6";
import exec from "k6/execution";
import http from "k6/http";
import { Api, fakeIp, json } from "../lib/client.js";
import { IS_LOCAL, SPOOF_IPS } from "../lib/config.js";
import { edgeCasePassed } from "../lib/metrics.js";
import { edgeFreeTenant, edgeProTenant, normalTenants, seed, usersWithRole } from "../lib/seed.js";

/* global __ENV */
const EDGE_AUTH = SPOOF_IPS || __ENV.EDGE_AUTH === "1";
const rand = (n) => Math.random().toString(36).slice(2, 2 + n);
const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

/** Records one edge-case assertion: a k6 check plus the edge_case_passed rate (threshold 100%). */
function expectCase(name, ok, res, detail) {
  edgeCasePassed.add(!!ok, { case: name });
  check(res || null, { [`edge: ${name}`]: () => !!ok });
  if (!ok) {
    const status = res ? res.status : "-";
    const body = res && res.body ? String(res.body).slice(0, 300) : "";
    console.error(`EDGE CASE FAILED: ${name} (status ${status}) ${detail || ""} ${body}`);
  }
}

// Each iteration signs in on its own block of fake IPs, so its logins don't collide with the
// traffic scenarios or with an earlier iteration of this one (the auth limit window is 60s).
function pass() {
  return (exec.scenario.name === "edge_peak" ? 25 : 0) + (exec.scenario.iterationInTest % 25);
}
function client(slot, tenant, user) {
  const base = 80000 + pass() * 100;
  const api = new Api({ ipSeed: base + slot, userAgent: `k6-edge/${slot}` });
  api.tenantId = tenant.id;
  api.plan = tenant.plan;
  if (user && !api.login(user.email, seed.password)) {
    expectCase(`sign in ${user.role} for edge cases`, false, null, user.email);
    return null;
  }
  return api;
}

const firstProject = (tenant) => tenant.projects[0];

/**
 * Edge cases and correctness under concurrency. Runs one VU through every check, once at the
 * start (quiet system) and again at peak load, so you see whether correctness holds when busy.
 */
export function edge() {
  if (!edgeProTenant || !edgeFreeTenant) {
    expectCase("seed has edge tenants", false, null, "re-run npm run loadtest:seed");
    return;
  }
  const proOwner = usersWithRole(edgeProTenant, "OWNER")[0];
  const proAdmin = usersWithRole(edgeProTenant, "ADMIN")[0];
  const [proMember, proMember2] = usersWithRole(edgeProTenant, "MEMBER");

  const owner = client(1, edgeProTenant, proOwner);
  const member = client(2, edgeProTenant, proMember);
  const admin = client(3, edgeProTenant, proAdmin);
  if (!owner || !member || !admin) return;
  const project = firstProject(edgeProTenant);

  group("idempotency: concurrent retries create one task", () => {
    const key = `k6-edge-${rand(12)}`;
    const title = `Idem ${rand(10)}`;
    const body = { projectId: project.id, title };
    const call = { method: "POST", path: "/api/v1/tasks", body, opts: {
      name: "POST /tasks (idempotent race)", headers: { "Idempotency-Key": key }, expect: [201, 409],
    } };
    const responses = member.batch([call, call, call, call, call]);
    const created = responses.filter((r) => r.status === 201);
    const ids = new Set(created.map((r) => json(r, "data.task.id")).filter(Boolean));
    const allowed = responses.every((r) => r.status === 201 || r.status === 409);
    expectCase("parallel same-key POSTs: only 201/409", allowed, responses.find((r) => r.status !== 201 && r.status !== 409));
    expectCase("parallel same-key POSTs: at most one task id", ids.size <= 1, created[0]);

    const list = member.get(`/api/v1/tasks?projectId=${project.id}&search=${encodeURIComponent(title)}&limit=10`, {
      name: "GET /tasks (search)",
    });
    const matches = (json(list, "data.items") || []).filter((t) => t.title === title);
    expectCase("parallel same-key POSTs: exactly one task stored", matches.length === 1, list, `found ${matches.length}`);

    const replay = member.post("/api/v1/tasks", body, {
      name: "POST /tasks (idempotent replay)", headers: { "Idempotency-Key": key }, expect: [201],
    });
    expectCase(
      "replay returns the cached response",
      replay.status === 201 && replay.headers["X-Cache-Lookup"] === "HIT-IDEMPOTENT" &&
        json(replay, "data.task.id") === (matches[0] && matches[0].id),
      replay,
    );
    const mismatch = member.post("/api/v1/tasks", { projectId: project.id, title: `${title} changed` }, {
      name: "POST /tasks (idempotency mismatch)", headers: { "Idempotency-Key": key }, expect: [422],
    });
    expectCase("same key, different body is 422", mismatch.status === 422, mismatch);
  });

  group("pagination: walking pages loses and repeats nothing", () => {
    const all = member.get(`/api/v1/tasks?projectId=${project.id}&limit=100`, { name: "GET /tasks" });
    const expected = (json(all, "data.items") || []).map((t) => t.id);
    const seen = [];
    let cursor = null;
    for (let page = 0; page < 60; page++) {
      const q = `/api/v1/tasks?projectId=${project.id}&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = member.get(q, { name: "GET /tasks (page walk)" });
      (json(res, "data.items") || []).forEach((t) => seen.push(t.id));
      cursor = json(res, "data.pageInfo.endCursor");
      if (!json(res, "data.pageInfo.hasNextPage") || !cursor) break;
    }
    const unique = new Set(seen);
    expectCase("page walk has no duplicates", unique.size === seen.length, all, `${seen.length} rows, ${unique.size} unique`);
    // New tasks from the parallel scenarios can only land on the first page (newest first),
    // so everything in the one-shot listing must still be found by the walk.
    expectCase("page walk finds every task", expected.every((id) => unique.has(id)), all,
      `listing ${expected.length}, walk ${unique.size}`);
  });

  group("optimistic locking: concurrent edits, one winner", () => {
    const created = member.post("/api/v1/tasks", { projectId: project.id, title: `OCC ${rand(8)}` }, {
      name: "POST /tasks", expect: [201],
    });
    const task = json(created, "data.task");
    if (!task) return expectCase("create task for locking test", false, created);
    const v = task.version;
    const call = (i) => ({ method: "PATCH", path: `/api/v1/tasks/${task.id}`, body: { title: `OCC winner ${i}`, version: v },
      opts: { name: "PATCH /tasks/:id (OCC race)", expect: [200, 409] } });
    const responses = member.batch([0, 1, 2, 3, 4].map(call));
    const wins = responses.filter((r) => r.status === 200).length;
    const conflicts = responses.filter((r) => r.status === 409).length;
    expectCase("5 parallel PATCHes at one version: exactly one 200", wins === 1 && conflicts === 4, responses[0],
      `wins ${wins}, conflicts ${conflicts}`);

    const stale = member.patch(`/api/v1/tasks/${task.id}`, { title: "stale" }, {
      name: "PATCH /tasks/:id (stale If-Match)", headers: { "If-Match": `"v${v}"` }, expect: [412],
    });
    expectCase("stale If-Match is 412", stale.status === 412, stale);
    const bad = member.patch(`/api/v1/tasks/${task.id}`, { title: "bad" }, {
      name: "PATCH /tasks/:id (bad If-Match)", headers: { "If-Match": "not-an-etag" }, expect: [400],
    });
    expectCase("malformed If-Match is 400", bad.status === 400, bad);
    const fresh = member.get(`/api/v1/tasks/${task.id}`, { name: "GET /tasks/:id" });
    const etag = fresh.headers.Etag || fresh.headers.ETag;
    const ok = member.patch(`/api/v1/tasks/${task.id}`, { title: "fresh" }, {
      name: "PATCH /tasks/:id (If-Match)", headers: { "If-Match": etag }, expect: [200],
    });
    expectCase("current ETag as If-Match is accepted", ok.status === 200, ok);
  });

  group("cache: a role change applies at once", () => {
    // Warm the membership cache (60s TTL), then demote. The next request must see the new role.
    member.get("/api/v1/projects?limit=5", { name: "GET /projects" });
    const demote = owner.patch(`/api/v1/tenants/${edgeProTenant.id}/members/${proMember.id}`, { role: "VIEWER" }, {
      name: "PATCH /tenants/:id/members/:userId", tenant: false,
    });
    expectCase("owner can demote a member", demote.status === 200, demote);
    const denied = member.post("/api/v1/tasks", { projectId: project.id, title: "should fail" }, {
      name: "POST /tasks (as demoted viewer)", expect: [403],
    });
    expectCase("demoted member is refused immediately (cache invalidated)", denied.status === 403, denied);
    const restore = owner.patch(`/api/v1/tenants/${edgeProTenant.id}/members/${proMember.id}`, { role: "MEMBER" }, {
      name: "PATCH /tenants/:id/members/:userId", tenant: false,
    });
    expectCase("owner can restore the member", restore.status === 200, restore);
    const allowed = member.post("/api/v1/tasks", { projectId: project.id, title: `Restored ${rand(6)}` }, {
      name: "POST /tasks", expect: [201],
    });
    expectCase("restored member can write again", allowed.status === 201, allowed);
  });

  group("cache: a revoked token stops working at once", () => {
    const created = admin.post("/api/v1/pats", { name: `edge-${rand(6)}`, scopes: ["tasks:read"] }, {
      name: "POST /pats", expect: [201],
    });
    const pat = json(created, "data.pat");
    if (!pat) return expectCase("create PAT for cache test", false, created);
    const bot = new Api({ ipSeed: 80000 + pass() * 100 + 99, userAgent: "k6-edge-pat" });
    bot.token = pat.rawToken;
    bot.tenantId = edgeProTenant.id;
    const before = bot.get(`/api/v1/tasks?projectId=${project.id}&limit=5`, { name: "GET /tasks (PAT)" });
    expectCase("PAT works before revocation", before.status === 200, before);
    admin.del(`/api/v1/pats/${pat.id}`, { name: "DELETE /pats/:id", expect: [204] });
    const after = bot.get(`/api/v1/tasks?projectId=${project.id}&limit=5`, { name: "GET /tasks (revoked PAT)", expect: [401] });
    expectCase("revoked PAT is 401 immediately (cache invalidated)", after.status === 401, after);
    bot.token = `pat_live_${rand(10)}${rand(10)}${rand(10)}`;
    const unknown = bot.get("/api/v1/projects", { name: "GET /projects (unknown PAT)", expect: [401] });
    expectCase("unknown PAT is 401", unknown.status === 401, unknown);
    const scope = new Api({ ipSeed: 80000 + pass() * 100 + 98 });
    scope.token = pat.rawToken; // revoked token on a write route: still 401, not 403/5xx
    scope.tenantId = edgeProTenant.id;
    const write = scope.post("/api/v1/tasks", { projectId: project.id, title: "x" }, { name: "POST /tasks (revoked PAT)", expect: [401] });
    expectCase("revoked PAT on a write route is 401", write.status === 401, write);
  });

  group("sessions: refresh token reuse revokes the family", () => {
    const victim = client(4, edgeProTenant, proMember2);
    if (!victim || !victim.refreshToken) return expectCase("login returns a refresh cookie", false, null);
    const r1 = victim.refreshToken;
    // An empty cookie jar: send only the token in the body, as an attacker holding a copy would.
    const opts = (name, expect) => ({ name, auth: false, tenant: false, expect, jar: new http.CookieJar() });
    const first = victim.post("/api/v1/auth/refresh", { refreshToken: r1 }, opts("POST /auth/refresh", [200]));
    const cookie = first.cookies.refreshToken && first.cookies.refreshToken[0];
    const r2 = cookie && cookie.value;
    expectCase("refresh rotates the token", first.status === 200 && r2 && r2 !== r1, first);
    const replay = victim.post("/api/v1/auth/refresh", { refreshToken: r1 }, opts("POST /auth/refresh (reuse)", [401]));
    expectCase("re-using an old refresh token is 401", replay.status === 401, replay);
    if (r2) {
      const child = victim.post("/api/v1/auth/refresh", { refreshToken: r2 }, opts("POST /auth/refresh (after reuse)", [401]));
      expectCase("reuse revokes the newer token too", child.status === 401, child);
    }
  });

  group("robustness: bad input is a 4xx, never a 5xx", () => {
    const raw = (name, method, path, body, expect, extra = {}) => member.request(method, path, body, { name, expect, ...extra });
    let r = raw("POST /tasks (malformed JSON)", "POST", "/api/v1/tasks", '{"title": "x", ', [400]);
    expectCase("malformed JSON is 400", r.status === 400, r);
    r = raw("POST /tasks (2MB body)", "POST", "/api/v1/tasks", JSON.stringify({ projectId: project.id, title: "x".repeat(2 * 1024 * 1024) }), [413]);
    expectCase("body over 1MB is 413", r.status === 413, r);
    r = raw("POST /tasks (wrong types)", "POST", "/api/v1/tasks", { projectId: project.id, title: 12345, priority: "NOPE" }, [422]);
    expectCase("wrong field types are 422", r.status === 422, r);
    r = raw("POST /tasks (unknown project)", "POST", "/api/v1/tasks", { projectId: uuid(), title: "orphan" }, [404, 422]);
    expectCase("task in a non-existent project is 404/422", r.status === 404 || r.status === 422, r);
    r = member.get("/api/v1/tasks/not-a-uuid", { name: "GET /tasks/:id (bad uuid)", expect: [422] });
    expectCase("bad UUID is 422", r.status === 422, r);
    r = member.get(`/api/v1/tasks/${uuid()}`, { name: "GET /tasks/:id (missing)", expect: [404] });
    expectCase("missing task is 404", r.status === 404, r);
    r = member.get("/api/v1/does-not-exist", { name: "GET (unknown route)", expect: [404] });
    expectCase("unknown route is 404", r.status === 404, r);
    r = member.get("/api/v1/projects", { name: "GET /projects (no token)", auth: false, expect: [401] });
    expectCase("no token is 401", r.status === 401, r);
    r = member.get("/api/v1/projects", { name: "GET /projects (garbage token)", auth: false, expect: [401],
      headers: { Authorization: "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0." } });
    expectCase("unsigned/garbage JWT is 401", r.status === 401, r);
    r = member.get("/api/v1/projects", { name: "GET /projects (no tenant)", tenant: false, expect: [400] });
    expectCase("missing X-Tenant-ID is 400", r.status === 400, r);
    for (const limit of [1000, -1, "abc"]) {
      r = member.get(`/api/v1/tasks?projectId=${project.id}&limit=${limit}`, { name: "GET /tasks (bad limit)", expect: [422] });
      expectCase(`limit=${limit} is 422`, r.status === 422, r);
    }
    r = member.get(`/api/v1/tasks?projectId=${project.id}&cursor=%%%garbage`, { name: "GET /tasks (bad cursor)", expect: [400, 422] });
    expectCase("garbage cursor is 400/422", r.status === 400 || r.status === 422, r);
    r = member.get(`/api/v1/tasks?projectId=${project.id}&search=${encodeURIComponent("' OR 1=1; DROP TABLE tasks;--")}`, {
      name: "GET /tasks (search)",
    });
    expectCase("SQL-looking search is a harmless 200", r.status === 200 && (json(r, "data.items") || []).length === 0, r);
    r = member.get(`/api/v1/tasks?projectId=${project.id}&search=${"a".repeat(201)}`, { name: "GET /tasks (long search)", expect: [422] });
    expectCase("search over 200 chars is 422", r.status === 422, r);

    const nasty = `<script>alert(1)</script> "quotes" 🚀 ünïcödé ${rand(5)}`;
    const made = member.post("/api/v1/tasks", { projectId: project.id, title: nasty }, { name: "POST /tasks", expect: [201] });
    const id = json(made, "data.task.id");
    const back = id ? member.get(`/api/v1/tasks/${id}`, { name: "GET /tasks/:id" }) : made;
    expectCase("HTML/emoji title is stored and returned verbatim", json(back, "data.task.title") === nasty, back);
  });

  group("isolation: other workspaces are invisible", () => {
    // A user of another (PRO) workspace: the FREE edge tenant may still be rate limited.
    const other = normalTenants.find((t) => t.plan === "PRO") || normalTenants[0];
    const outsider = client(5, other, usersWithRole(other, "MEMBER")[0] || other.users[0]);
    if (!outsider) return;
    const proTask = firstProject(edgeProTenant).taskIds[0];
    let r = outsider.get(`/api/v1/tasks/${proTask}`, { name: "GET /tasks/:id (other tenant's task)", expect: [404] });
    expectCase("another tenant's task is 404 (RLS)", r.status === 404, r);
    outsider.tenantId = edgeProTenant.id;
    r = outsider.get("/api/v1/projects", { name: "GET /projects (not a member)", expect: [403] });
    expectCase("X-Tenant-ID of a workspace you're not in is 403", r.status === 403, r);
  });

  group("rate limit: FREE plan is capped per workspace", () => {
    // Runs last on the FREE tenant: it uses up that workspace's 60 req/min for a minute.
    const free = client(6, edgeFreeTenant, usersWithRole(edgeFreeTenant, "OWNER")[0]);
    if (!free) return;
    const call = { method: "GET", path: "/api/v1/projects?limit=1", opts: { name: "GET /projects (FREE burst)", expect: [200, 429] } };
    const statuses = [];
    let limited = null;
    for (let b = 0; b < 8; b++) {
      free.batch(Array(10).fill(call)).forEach((res) => {
        statuses.push(res.status);
        if (res.status === 429 && !limited) limited = res;
      });
    }
    const ok = statuses.filter((s) => s === 200).length;
    const throttled = statuses.filter((s) => s === 429).length;
    expectCase("FREE burst: some requests are 429", throttled > 0, limited, `200s ${ok}, 429s ${throttled}`);
    expectCase("FREE burst: no more than 60 allowed per minute", ok <= 60, limited, `200s ${ok}`);
    expectCase("FREE burst: only 200/429", ok + throttled === statuses.length, null, statuses.join(","));
    expectCase("429 carries Retry-After and RateLimit headers",
      !!limited && Number(limited.headers["Retry-After"]) > 0 && limited.headers["Ratelimit-Limit"] !== undefined, limited);
    const pro = member.get("/api/v1/projects?limit=1", { name: "GET /projects" });
    expectCase("another workspace is unaffected by the FREE limit", pro.status === 200, pro);
  });

  if (EDGE_AUTH) {
    group("rate limit: password guessing is blocked per IP", () => {
      const base = 86000 + pass() * 10;
      const bot = new Api({ ipSeed: base, userAgent: "credential-stuffer/0.1" });
      const statuses = [];
      let limited = null;
      for (let i = 0; i < 24; i++) {
        const r = bot.post("/api/v1/auth/login", { email: `nobody-${rand(8)}@loadtest.example.com`, password: "wrong-password-123" }, {
          name: "POST /auth/login (guessing)", auth: false, tenant: false, expect: [401, 429],
        });
        statuses.push(r.status);
        if (r.status === 429 && !limited) limited = r;
      }
      const firstLimited = statuses.indexOf(429);
      expectCase("login is limited to 20/min per IP", firstLimited >= 18 && firstLimited <= 20, limited, statuses.join(","));
      expectCase("login 429 has Retry-After", !!limited && Number(limited.headers["Retry-After"]) > 0, limited);
      if (SPOOF_IPS) {
        // Another IP is unaffected (only meaningful when we control the client IP).
        const human = client(7, edgeProTenant, proOwner);
        expectCase("a different IP can still sign in", !!human, null);
      }
    });
  }

  group("proxy: the server sees the real client IP", () => {
    const events = owner.get("/api/v1/users/me/security-events?limit=1", { name: "GET /users/me/security-events", tenant: false });
    const ip = json(events, "data.events.0.ipAddress");
    const privateIp = /^(10\.|127\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1|fc|fd|::ffff:(10|127|192\.168)\.)/i
      .test(ip || "");
    if (IS_LOCAL) {
      console.log(`client IP recorded by the API: ${ip} (local run: expected ${owner.ip || "127.0.0.1/::1"})`);
    } else {
      check(events, { "server records a public client IP (trust proxy is right)": () => !!ip && !privateIp });
      if (!ip || privateIp) {
        console.warn(`The API recorded client IP "${ip}". That is a proxy address: per-IP rate limits would ` +
          `lump every user together. Check app.set("trust proxy", N) matches the proxy hops in front of the API.`);
      }
    }
  });
}
