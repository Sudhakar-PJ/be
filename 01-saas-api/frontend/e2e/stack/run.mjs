// Starts the whole E2E stack and keeps it running until stopped (Playwright's webServer runs
// this for `npm run e2e:stack`):
//   Docker: Postgres :5434, Redis :6380 (compose.yml)
//   mail catcher :4199, backend API :4100 and worker, Vite :3100 proxying /api to :4100
// The backend reuses its own .env.test settings (JWT keys and the like) with this stack's
// database, Redis and mail catcher on top. Logs go to e2e/stack/.logs/.
import { spawn, execFileSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const frontend = join(here, "../..");
const backend = join(frontend, "../backend");
const logs = join(here, ".logs");
mkdirSync(logs, { recursive: true });

export const PORTS = { web: 3100, api: 4100, mail: 4199 };

const children = [];
let stopping = false;

function fail(message) {
  console.error(`\n[e2e stack] ${message}\n`);
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exit(1);
}

// Without RESEND_BASE_URL the backend would post these emails to the real Resend API.
const envSource = readFileSync(join(backend, "src/config/env.ts"), "utf8");
if (!envSource.includes("RESEND_BASE_URL")) {
  fail(
    "The backend has no RESEND_BASE_URL setting yet, so its emails can't be caught.\n" +
      "Add it first (see e2e/stack/README.md), then run again.",
  );
}

// Both env files are git-ignored. CI has neither: it passes the JWT keys (the only settings
// without a default) in the environment instead.
const readEnvFile = (name) => {
  const file = join(backend, name);
  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
};
const fromEnvTest = readEnvFile(".env.test");
const env = {
  ...process.env,
  ...fromEnvTest,
  NODE_ENV: "development",
  PORT: String(PORTS.api),
  LOG_LEVEL: "info",
  CORS_ORIGIN: `http://localhost:${PORTS.web}`,
  APP_BASE_URL: `http://localhost:${PORTS.web}`,
  APP_NAME: "Docket",
  MIGRATION_DATABASE_URL: "postgresql://saas_owner:docket_e2e_local@localhost:5434/docket_e2e",
  // app_runtime's password is the migrations' fixed local one (refused in production).
  DATABASE_URL:
    "postgresql://app_runtime:CHANGE_ME_LOCAL_RUNTIME_PASSWORD@localhost:5434/docket_e2e",
  DATABASE_POOL_MIN: "1",
  DATABASE_POOL_MAX: "10",
  REDIS_URL: "redis://localhost:6380",
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "e2e-local-not-a-real-key",
  RESEND_BASE_URL: `http://127.0.0.1:${PORTS.mail}`,
  EMAIL_FROM: "Docket <no-reply@docket.example>",
  METRICS_PORT: "9200",
  WORKER_METRICS_PORT: "9201",
};

// The backend also loads backend/.env for any key not set here. Every key in it must be set
// above, so nothing from the dev setup (Neon, Upstash, Resend) can leak into this stack.
const devKeys = Object.keys(readEnvFile(".env"));
const leaking = devKeys.filter((key) => !(key in env) && /^[A-Z][A-Z0-9_]*$/.test(key));
if (leaking.length) fail(`Set these for the E2E stack in run.mjs: ${leaking.join(", ")}`);

function run(command, args, options) {
  execFileSync(command, args, { stdio: "inherit", ...options });
}

console.log("[e2e stack] starting Postgres and Redis");
try {
  run("docker", ["compose", "-f", join(here, "compose.yml"), "up", "-d", "--wait"]);
} catch {
  fail("Docker didn't start the services. Is the Docker daemon running? (systemctl status docker)");
}

console.log("[e2e stack] migrating");
run("npm", ["run", "--silent", "migrate:up"], { cwd: backend, env });

function start(name, command, args, options) {
  const log = createWriteStream(join(logs, `${name}.log`), { flags: "w" });
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  child.on("exit", (code) => {
    if (!stopping) fail(`${name} exited (${String(code)}); see e2e/stack/.logs/${name}.log`);
  });
  children.push(child);
}

const tsx = join(backend, "node_modules/.bin/tsx");
if (!existsSync(tsx)) fail("Backend dependencies missing: run npm ci in 01-saas-api/backend.");

start("mail", process.execPath, [join(here, "mail-catcher.mjs")], {
  env: { ...process.env, MAIL_CATCHER_PORT: String(PORTS.mail) },
});
start("api", tsx, ["src/index.ts"], { cwd: backend, env });
start("worker", tsx, ["src/jobs/worker.ts"], { cwd: backend, env });
// Next to your own `npm run dev` on :3000: bypass Vite's one-server-per-project lock, and keep
// a separate dependency cache so the two servers never rewrite each other's.
start(
  "web",
  join(frontend, "node_modules/.bin/vite"),
  ["--port", String(PORTS.web), "--bypass-lock"],
  {
    cwd: frontend,
    env: {
      ...process.env,
      API_PROXY_TARGET: `http://localhost:${PORTS.api}`,
      VITE_CACHE_DIR: "node_modules/.vite-e2e",
    },
  },
);
console.log(`[e2e stack] up: http://localhost:${PORTS.web} (logs in e2e/stack/.logs)`);

function stop() {
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  // Containers stay up for the next run; `npm run e2e:stack:down` removes them.
  setTimeout(() => process.exit(0), 1500);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
