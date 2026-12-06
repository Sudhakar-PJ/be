import { check } from "k6";
import exec from "k6/execution";
import { Api } from "../lib/client.js";

// Bots. Each bot has its own fake IP (local runs, SPOOF_IPS=1). They run next to the real
// users so the report shows two things: the bots get 429s, and the real users don't notice.
// On remote runs every request leaves from your one IP, so bots would throttle your own
// simulated users too: main.js only enables these with ABUSE=1 there.

const rand = (n) => Math.random().toString(36).slice(2, 2 + n);
const bots = {};
function bot(kind, ipSeed, userAgent) {
  const key = `${kind}:${ipSeed}`;
  if (!bots[key]) bots[key] = new Api({ ipSeed, userAgent });
  return bots[key];
}

/** Credential stuffing: a handful of IPs trying leaked email/password pairs as fast as they can. */
export function abuseLogin() {
  const api = bot("login", 100000 + (exec.vu.idInTest % 8), "python-requests/2.31");
  const res = api.post(
    "/api/v1/auth/login",
    { email: `leak-${rand(8)}@example.org`, password: `Password${rand(4)}!` },
    { name: "POST /auth/login (bot)", auth: false, tenant: false, expect: [401, 429], tags: { bot: "login" } },
  );
  check(res, { "bot login never succeeds": (r) => r.status === 401 || r.status === 429 });
}

/**
 * One IP flooding the API well above 100 req/s (the global limit is 6000/min per IP).
 * Unauthenticated requests: the cheapest thing a bot can send, still has to be refused.
 */
export function abuseFlood() {
  const api = bot("flood", 101000, "Mozilla/5.0 (compatible; flood/1.0)");
  const res = api.get("/api/v1/projects", { name: "GET /projects (flood)", auth: false, tenant: false, expect: [401, 429], tags: { bot: "flood" } });
  check(res, { "flood gets 401/429, never 5xx": (r) => r.status === 401 || r.status === 429 });
}

/** Guessing invitation tokens on the public preview endpoint (no auth, only the global limit). */
export function abuseScrape() {
  const api = bot("scrape", 102000 + (exec.vu.idInTest % 4), "curl/8.5.0");
  const token = `${rand(10)}${rand(10)}${rand(10)}${rand(10)}`;
  const res = api.get(`/api/v1/invitations/${token}`, {
    name: "GET /invitations/:token (guess)", auth: false, tenant: false, expect: [400, 404, 410, 422, 429], tags: { bot: "scrape" },
  });
  check(res, { "guessed invitation token never resolves": (r) => r.status !== 200 && r.status < 500 });
}
