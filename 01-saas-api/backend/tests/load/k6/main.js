/* global __ENV */
// Load test entry point. See tests/load/README.md.
//
//   npm run loadtest                         # smoke profile against http://localhost:4000
//   PROFILE=load npm run loadtest
//   BASE_URL=https://api-staging.example.com PROFILE=load VUS_SCALE=0.3 npm run loadtest

import { textSummary } from "https://jslib.k6.io/k6-summary/0.0.2/index.js";
import { IS_LOCAL, ONLY, PROFILE, SPOOF_IPS, BASE_URL, EMAIL_SAFE } from "./lib/config.js";
import { seed } from "./lib/seed.js";
import { createIntegrationTokens, revokeIntegrationTokens } from "./scenarios/integrations.js";

export { browse } from "./scenarios/browse.js";
export { work } from "./scenarios/work.js";
export { admin } from "./scenarios/admin.js";
export { account } from "./scenarios/account.js";
export { integrations } from "./scenarios/integrations.js";
export { probes } from "./scenarios/probes.js";
export { edge } from "./scenarios/edge.js";
export { abuseLogin, abuseFlood, abuseScrape } from "./scenarios/abuse.js";

const VUS_SCALE = Number(__ENV.VUS_SCALE || 1);
const LATENCY_SCALE = Number(__ENV.LATENCY_SCALE || 1);
// Bots need control of the client IP; remotely they would throttle our own simulated users.
const ABUSE = __ENV.ABUSE ? __ENV.ABUSE === "1" : SPOOF_IPS;

// ---------------------------------------------------------------------------------------
// Profiles. `mix` is the number of concurrent users per journey at 1x; `shape` is a list of
// [duration, multiplier] steps for every user journey. `peak` is when the second edge-case
// pass runs (under the heaviest load). `abuseAt` is when the bots start.
// ---------------------------------------------------------------------------------------
const LOAD_MIX = { browse: 40, work: 20, admin: 5, account: 10, integrationsRps: 5 };
const PROFILES = {
  smoke: {
    mix: { browse: 2, work: 2, admin: 1, account: 1, integrationsRps: 1 },
    shape: [["15s", 1], ["1m30s", 1], ["10s", 0]],
    peak: "1m15s", // > 60s after the first pass, so the FREE-plan window has reset
    abuseAt: null,
  },
  load: {
    mix: LOAD_MIX,
    shape: [["2m", 1], ["8m", 1], ["1m", 0]],
    peak: "6m",
    abuseAt: "4m",
  },
  stress: {
    mix: LOAD_MIX,
    shape: [["2m", 1], ["3m", 1], ["2m", 2], ["3m", 2], ["2m", 3], ["3m", 3], ["2m", 0]],
    peak: "13m",
    abuseAt: "8m",
  },
  spike: {
    mix: LOAD_MIX,
    shape: [["30s", 0.2], ["1m", 0.2], ["20s", 3], ["2m", 3], ["20s", 0.2], ["2m", 0.2], ["10s", 0]],
    peak: "2m30s",
    abuseAt: null,
  },
  soak: {
    mix: LOAD_MIX,
    shape: [["3m", 0.6], [__ENV.SOAK_DURATION || "1h", 0.6], ["2m", 0]],
    peak: "30m",
    abuseAt: null,
  },
  // Keeps adding users until a threshold breaks (then aborts): finds the ceiling.
  breakpoint: {
    mix: LOAD_MIX,
    shape: [["20m", 10]],
    peak: null,
    abuseAt: null,
  },
};
const profile = PROFILES[PROFILE];
if (!profile) throw new Error(`Unknown PROFILE "${PROFILE}". Use one of: ${Object.keys(PROFILES).join(", ")}`);

const vus = (n) => Math.max(1, Math.round(n * VUS_SCALE));
const stages = (target) => profile.shape.map(([duration, m]) => ({ duration, target: m === 0 ? 0 : Math.max(1, Math.round(target * m * VUS_SCALE)) }));
const totalSeconds = profile.shape.reduce((s, [d]) => s + seconds(d), 0);
function seconds(d) {
  let total = 0;
  String(d).replace(/(\d+)(h|m|s)/g, (_, n, u) => (total += Number(n) * { h: 3600, m: 60, s: 1 }[u]));
  return total;
}
const journey = (exec, target) => ({
  executor: "ramping-vus",
  exec,
  startVUs: 0,
  stages: stages(target),
  gracefulRampDown: "30s",
  gracefulStop: "30s",
});

const all = {
  browse: journey("browse", profile.mix.browse),
  work: journey("work", profile.mix.work),
  admin: journey("admin", profile.mix.admin),
  account: journey("account", profile.mix.account),
  integrations: {
    executor: "constant-arrival-rate",
    exec: "integrations",
    rate: Math.max(1, Math.round(profile.mix.integrationsRps * VUS_SCALE)),
    timeUnit: "1s",
    duration: `${totalSeconds}s`,
    preAllocatedVUs: vus(5),
    maxVUs: vus(20),
  },
  // Load balancer / uptime monitor: one check every 2 seconds.
  probes: {
    executor: "constant-arrival-rate",
    exec: "probes",
    rate: 1,
    timeUnit: "2s",
    duration: `${totalSeconds}s`,
    preAllocatedVUs: 1,
    maxVUs: 2,
  },
  edge: { executor: "per-vu-iterations", exec: "edge", vus: 1, iterations: 1, startTime: "5s", maxDuration: "5m" },
};
if (profile.peak) {
  all.edge_peak = { executor: "per-vu-iterations", exec: "edge", vus: 1, iterations: 1, startTime: profile.peak, maxDuration: "5m" };
}
// ABUSE_AT overrides the start; selecting SCENARIOS=abuse on a profile without bots starts them at 10s.
const abuseAt = __ENV.ABUSE_AT || profile.abuseAt || (ONLY.includes("abuse") ? "10s" : null);
if (ABUSE && abuseAt) {
  const at = abuseAt;
  all.abuse_login = { executor: "constant-arrival-rate", exec: "abuseLogin", rate: 10, timeUnit: "1s", duration: "90s", startTime: at, preAllocatedVUs: 8, maxVUs: 16 };
  // 150 req/s from one IP for 75s: the 6000/min limit trips after ~40s.
  all.abuse_flood = { executor: "constant-arrival-rate", exec: "abuseFlood", rate: 150, timeUnit: "1s", duration: "75s", startTime: at, preAllocatedVUs: 30, maxVUs: 100 };
  all.abuse_scrape = { executor: "constant-arrival-rate", exec: "abuseScrape", rate: 20, timeUnit: "1s", duration: "90s", startTime: at, preAllocatedVUs: 4, maxVUs: 12 };
}

// SCENARIOS=browse,edge picks a subset ("abuse" selects all three bots).
const wanted = (name) => ONLY.length === 0 || ONLY.includes(name) || (name.startsWith("abuse_") && ONLY.includes("abuse")) ||
  (name === "edge_peak" && ONLY.includes("edge"));
const scenarios = {};
for (const [name, cfg] of Object.entries(all)) if (wanted(name)) scenarios[name] = cfg;
if (Object.keys(scenarios).length === 0) throw new Error(`SCENARIOS="${ONLY.join(",")}" matched nothing. Names: ${Object.keys(all).join(", ")}`);
const has = (name) => !!scenarios[name];

// ---------------------------------------------------------------------------------------
// Thresholds: the pass/fail contract. Latency budgets scale with LATENCY_SCALE (e.g. 2 on a
// small staging box). Only thresholds for included scenarios are set.
// ---------------------------------------------------------------------------------------
const ms = (n) => Math.round(n * LATENCY_SCALE);
const abort = PROFILE === "breakpoint";
const lim = (expr) => (abort ? { threshold: expr, abortOnFail: true, delayAbortEval: "1m" } : expr);

const thresholds = {
  server_errors: [lim("rate<0.001")],
  unexpected_status: [lim("rate<0.01")],
  checks: ["rate>0.99"],
};
const scenarioBudgets = { browse: [400, 1200], work: [600, 1500], admin: [1200, 3000], account: [400, 1200], integrations: [400, 1200], probes: [150, 500] };
for (const [name, [p95, p99]] of Object.entries(scenarioBudgets)) {
  if (!has(name)) continue;
  thresholds[`http_req_duration{scenario:${name}}`] = [lim(`p(95)<${ms(p95)}`), `p(99)<${ms(p99)}`];
}
// Per-endpoint budgets (also what makes them show in the report). p95 in ms.
const endpointBudgets = {
  "GET /users/me": 200,
  "GET /tenants": 250,
  "GET /projects": 300,
  "GET /projects/:id": 250,
  "GET /tasks": 400,
  "GET /tasks (filtered)": 500,
  "GET /tasks (search)": 600,
  "GET /tasks/:id": 250,
  "GET /tasks/:id/activity": 400,
  "POST /tasks": 600,
  "PATCH /tasks/:id": 600,
  "POST /projects": 800,
  "DELETE /projects/:id": 800,
  "GET /trash": 600,
  "POST /pats": 600,
  "POST /webhooks": 600,
  "POST /auth/login": 1500, // Argon2 by design
  "POST /auth/refresh": 400,
  "GET /tasks (PAT)": 400,
  "GET /ready": 150,
};
for (const [name, p95] of Object.entries(endpointBudgets)) {
  thresholds[`http_req_duration{name:${name}}`] = [`p(95)<${ms(p95)}`];
}
if (has("edge") || has("edge_peak")) thresholds.edge_case_passed = ["rate==1"];
if (has("admin")) thresholds.export_duration = [`p(95)<${ms(30000)}`];
if (has("abuse_flood")) thresholds["http_reqs{bot:flood,status:429}"] = ["count>0"];
if (has("abuse_login")) thresholds["http_reqs{bot:login,status:429}"] = ["count>0"];
if (has("abuse_login")) thresholds["http_reqs{bot:login,status:200}"] = ["count==0"];

export const options = {
  scenarios,
  thresholds,
  setupTimeout: "3m",
  teardownTimeout: "2m",
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
  discardResponseBodies: false,
  userAgent: "k6-loadtest",
  insecureSkipTLSVerify: false,
  tags: { profile: PROFILE, target: IS_LOCAL ? "local" : "remote" },
};

export function setup() {
  console.log(
    `Load test: profile=${PROFILE} target=${BASE_URL} scale=${VUS_SCALE} spoofIps=${SPOOF_IPS} ` +
      `emailSafe=${EMAIL_SAFE} abuse=${ABUSE} seed=${seed.run} scenarios=${Object.keys(scenarios).join(",")}`,
  );
  if (!IS_LOCAL && !SPOOF_IPS) {
    console.warn(
      "Remote run: every simulated user shares this machine's IP, so per-IP limits (login 20/min, " +
        "API 6000/min) apply to the whole test. Expect login retries while users sign in.",
    );
  }
  const integrationTokens = has("integrations") ? createIntegrationTokens(5) : [];
  return { integrationTokens };
}

export function teardown(data) {
  revokeIntegrationTokens(data.integrationTokens || []);
}

// ---------------------------------------------------------------------------------------
// Report: k6's text summary, plus a short verdict and the raw JSON in tests/load/results/.
// ---------------------------------------------------------------------------------------
function collectChecks(group, out) {
  (group.checks || []).forEach((c) => out.push(c));
  (group.groups || []).forEach((g) => collectChecks(g, out));
  return out;
}

export function handleSummary(data) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = __ENV.RESULTS_DIR || "../results";
  const m = data.metrics;
  const val = (name, key) => (m[name] && m[name].values ? m[name].values[key] : undefined);
  const failedThresholds = [];
  for (const [name, metric] of Object.entries(m)) {
    for (const [expr, t] of Object.entries(metric.thresholds || {})) if (!t.ok) failedThresholds.push(`${name}: ${expr}`);
  }
  const failedChecks = collectChecks(data.root_group, []).filter((c) => c.fails > 0)
    .map((c) => `${c.name}: ${c.fails} failed / ${c.passes} passed`);
  const endpoints = Object.keys(m)
    .filter((k) => k.startsWith("http_req_duration{name:"))
    .map((k) => ({ name: k.slice(23, -1), p95: m[k].values["p(95)"], p99: m[k].values["p(99)"], ok: Object.values(m[k].thresholds || {}).every((t) => t.ok) }))
    .sort((a, b) => b.p95 - a.p95);
  const fmt = (n) => (n === undefined ? "-" : `${Math.round(n)}ms`);
  const lines = [
    `# Load test report: ${PROFILE} @ ${BASE_URL} (${stamp})`,
    "",
    `Verdict: ${failedThresholds.length === 0 ? "PASS" : "FAIL"}`,
    `Requests: ${val("http_reqs", "count")} (${(val("http_reqs", "rate") || 0).toFixed(1)}/s), iterations: ${val("iterations", "count")}`,
    `Server errors (5xx): ${((val("server_errors", "rate") || 0) * 100).toFixed(3)}%   Unexpected statuses: ${((val("unexpected_status", "rate") || 0) * 100).toFixed(3)}%`,
    `429s: ${val("rate_limited", "count") || 0}   503 load-shed: ${val("load_shed", "count") || 0}   login retries: ${val("login_retries", "count") || 0}`,
    `Token refreshes: ${val("token_refreshes", "count") || 0}   OCC conflicts: ${val("occ_conflicts", "count") || 0}   idempotent replays: ${val("idempotent_replays", "count") || 0}`,
    `Edge cases passed: ${val("edge_case_passed", "rate") === undefined ? "not run" : `${(val("edge_case_passed", "rate") * 100).toFixed(1)}%`}`,
    "",
    "## Failed thresholds",
    ...(failedThresholds.length ? failedThresholds.map((t) => `- ${t}`) : ["- none"]),
    "",
    "## Failed checks",
    ...(failedChecks.length ? failedChecks.map((c) => `- ${c}`) : ["- none"]),
    "",
    "## Endpoints (slowest p95 first)",
    "| endpoint | p95 | p99 | budget |",
    "|---|---|---|---|",
    ...endpoints.map((e) => `| ${e.name} | ${fmt(e.p95)} | ${fmt(e.p99)} | ${e.ok ? "ok" : "OVER"} |`),
    "",
  ];
  const report = lines.join("\n");
  return {
    stdout: `${textSummary(data, { indent: " ", enableColors: true })}\n\n${report}\n`,
    [`${dir}/${PROFILE}-${stamp}.md`]: report,
    [`${dir}/${PROFILE}-${stamp}.json`]: JSON.stringify(data, null, 2),
  };
}
