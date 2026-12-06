import http from "k6/http";
import { sleep } from "k6";
import encoding from "k6/encoding";
import { BASE_URL, SPOOF_IPS } from "./config.js";
import {
  loadShed,
  loginRetries,
  rateLimited,
  serverErrors,
  tokenRefreshes,
  unexpectedStatus,
} from "./metrics.js";

const callbacks = {};
/** Marks only the given statuses as "expected", so http_req_failed reflects real failures. */
function expected(statuses) {
  const key = statuses.join(",");
  if (!callbacks[key]) callbacks[key] = http.expectedStatuses(...statuses);
  return callbacks[key];
}

// First few unexpected responses per endpoint+status, so a failed threshold can be explained.
const unexpectedSeen = {};
function logUnexpected(res, expect, name) {
  const key = `${name} ${res.status}`;
  unexpectedSeen[key] = (unexpectedSeen[key] || 0) + 1;
  if (unexpectedSeen[key] > 3) return;
  const body = res.body ? String(res.body).slice(0, 240) : "";
  console.warn(`unexpected ${res.status} (wanted ${expect.join("/")}) on ${name}: ${body}`);
}

/** A fake client IP in the 198.18.0.0/15 benchmarking range, unique per number. */
export function fakeIp(n) {
  return `198.${18 + ((n >> 16) & 1)}.${(n >> 8) & 255}.${n & 255}`;
}

export function json(res, selector) {
  try {
    return selector ? res.json(selector) : res.json();
  } catch (_) {
    return undefined;
  }
}

function jwtExp(token) {
  try {
    const payload = JSON.parse(encoding.b64decode(token.split(".")[1], "rawurl", "s"));
    return payload.exp || 0;
  } catch (_) {
    return 0;
  }
}

/**
 * One API client = one browser/device: its own tokens, tenant and client IP.
 * Every request is tagged with a route `name` (so /tasks/<uuid> groups into one metric)
 * and classified against the statuses the calling step expects.
 */
export class Api {
  constructor({ ipSeed, userAgent } = {}) {
    this.ip = SPOOF_IPS && ipSeed !== undefined ? fakeIp(ipSeed) : null;
    this.userAgent = userAgent || "k6-loadtest";
    this.token = null; // JWT access token or PAT
    this.refreshToken = null;
    this.tokenExp = 0;
    this.tenantId = null;
    this.email = null;
    this.password = null;
    /** Tenant plan. On FREE (60 req/min for the whole workspace) a 429 is the product working. */
    this.plan = null;
    // Own cookie jar: one Api = one browser. (k6 otherwise shares one jar per VU, and the API
    // prefers the refreshToken cookie over the body, so clients would use each other's.)
    this.jar = new http.CookieJar();
  }

  build(method, path, body, opts = {}) {
    const expect = opts.expect || [200];
    const headers = { "User-Agent": this.userAgent, ...(opts.headers || {}) };
    if (body !== undefined && body !== null && typeof body !== "string") {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(body);
    } else if (typeof body === "string" && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (opts.auth !== false && this.token) headers.Authorization = `Bearer ${this.token}`;
    if (opts.tenant !== false && this.tenantId) headers["X-Tenant-ID"] = this.tenantId;
    if (this.ip) headers["X-Forwarded-For"] = this.ip;
    const name = opts.name || path.split("?")[0];
    return {
      expect,
      name,
      req: [
        method,
        `${BASE_URL}${path}`,
        body === undefined ? null : body,
        {
          headers,
          jar: opts.jar || this.jar,
          tags: { name, ...(opts.tags || {}) },
          responseCallback: expected(expect),
          timeout: opts.timeout || "30s",
        },
      ],
    };
  }

  record(res, expect, name) {
    const planLimited = res.status === 429 && this.plan === "FREE";
    const unexpected = !expect.includes(res.status) && !planLimited;
    unexpectedStatus.add(unexpected, { name });
    if (unexpected) logUnexpected(res, expect, name);
    serverErrors.add(res.status >= 500 && res.status !== 503, { name });
    if (res.status === 429) rateLimited.add(1, { name, plan: this.plan || "none" });
    if (res.status === 503) loadShed.add(1, { name });
    return res;
  }

  /**
   * One request. A 429 is handled like a well-behaved frontend would: wait for Retry-After
   * (capped at 10s) and try again, up to `retries` times (default 1; 0 for edge cases that
   * want to see the 429 itself).
   */
  request(method, path, body, opts = {}) {
    const { expect, name, req } = this.build(method, path, body, opts);
    const retries = opts.retries === undefined ? (expect.includes(429) ? 0 : 1) : opts.retries;
    let res = http.request(...req);
    for (let i = 0; i < retries && res.status === 429; i++) {
      rateLimited.add(1, { name, plan: this.plan || "none", retried: "true" });
      sleep(Math.min(Number(res.headers["Retry-After"] || 1), 10) + Math.random());
      res = http.request(...req);
    }
    return this.record(res, expect, name);
  }

  /** Sends requests in parallel (true concurrency, for race-condition checks). */
  batch(calls) {
    const built = calls.map((c) => this.build(c.method, c.path, c.body, c.opts || {}));
    const responses = http.batch(built.map((b) => b.req));
    return responses.map((res, i) => this.record(res, built[i].expect, built[i].name));
  }

  get(path, opts) {
    return this.request("GET", path, null, opts);
  }
  post(path, body, opts) {
    return this.request("POST", path, body === undefined ? {} : body, opts);
  }
  patch(path, body, opts) {
    return this.request("PATCH", path, body, opts);
  }
  del(path, opts) {
    return this.request("DELETE", path, null, opts);
  }

  /**
   * Password login. A 429 (per-IP auth limit: 20/min) is honoured like a real client would:
   * wait for Retry-After, then try again.
   */
  login(email, password, { maxAttempts = 8 } = {}) {
    this.email = email;
    this.password = password;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = this.post(
        "/api/v1/auth/login",
        { email, password },
        { auth: false, tenant: false, expect: [200, 429], name: "POST /auth/login" },
      );
      if (res.status === 200) {
        this.token = json(res, "data.accessToken");
        const cookie = res.cookies.refreshToken && res.cookies.refreshToken[0];
        this.refreshToken = cookie ? cookie.value : null;
        this.tokenExp = jwtExp(this.token);
        return !!this.token;
      }
      if (res.status === 429) {
        loginRetries.add(1);
        sleep(Number(res.headers["Retry-After"] || 5) + Math.random() * 2);
        continue;
      }
      return false;
    }
    return false;
  }

  /** Refreshes the access token shortly before it expires (as the frontend would). */
  ensureFresh() {
    if (!this.refreshToken || Date.now() / 1000 < this.tokenExp - 60) return true;
    const res = this.post(
      "/api/v1/auth/refresh",
      { refreshToken: this.refreshToken },
      { auth: false, tenant: false, expect: [200, 401, 429], name: "POST /auth/refresh" },
    );
    if (res.status === 200) {
      tokenRefreshes.add(1);
      this.token = json(res, "data.accessToken");
      const cookie = res.cookies.refreshToken && res.cookies.refreshToken[0];
      if (cookie) this.refreshToken = cookie.value;
      this.tokenExp = jwtExp(this.token);
      return true;
    }
    // Session gone (revoked/expired) or throttled: sign in again.
    return this.login(this.email, this.password);
  }
}

/** Human think time between actions, scaled by THINK_SCALE. */
export function think(minSeconds, maxSeconds, scale) {
  sleep((minSeconds + Math.random() * (maxSeconds - minSeconds)) * scale);
}
