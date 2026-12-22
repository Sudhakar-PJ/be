import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { refreshFails, refreshHandler } from "@/test/handlers/auth";
import { server } from "@/test/server";

import { createApiClient, unwrap } from "./client";
import { isApiProblem } from "./problem";
import { createSession, type Session } from "./session";

// Each "tab" is its own session; tabs in one test share a channel and lock name.
const open: Session[] = [];
let nextName = 0;
function newTab(name = `tab-group-${String(++nextName)}`) {
  const tab = createSession({ channelName: name, lockName: name });
  open.push(tab);
  return { tab, name };
}

afterEach(() => {
  for (const tab of open.splice(0)) tab.dispose();
  vi.useRealTimers();
});

/** Accepts only `current()`; anything else gets 401 TOKEN_EXPIRED. Counts every request. */
function protectedMe(current: () => string) {
  const calls = { count: 0 };
  server.use(
    http.get("*/api/v1/users/me", ({ request }) => {
      calls.count += 1;
      return request.headers.get("Authorization") === `Bearer ${current()}`
        ? HttpResponse.json({ status: "success", data: { id: "user-1" } })
        : problem(401, "TOKEN_EXPIRED");
    }),
  );
  return calls;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("refresh race", () => {
  it("collapses ten parallel 401s into one refresh, and all ten succeed", async () => {
    let current = "";
    const { handler, calls } = refreshHandler(() => (current = makeJwt()));
    server.use(handler);
    protectedMe(() => current);
    const { tab } = newTab();
    const api = createApiClient({ session: tab });
    tab.setToken(makeJwt({ expInSeconds: -10 })); // expired, rejected by the server

    const results = await Promise.all(
      Array.from({ length: 10 }, () => api.GET("/api/v1/users/me")),
    );

    expect(calls.count).toBe(1);
    expect(results.every((r) => r.response.ok)).toBe(true);
    expect(tab.getAccessToken()).toBe(current);
  });

  it("refreshes once across two tabs: the second reuses the token the first shared", async () => {
    let current = "";
    const { handler, calls } = refreshHandler(() => (current = makeJwt()));
    server.use(handler);
    const { tab: first, name } = newTab();
    const { tab: second } = newTab(name);
    const stale = makeJwt({ expInSeconds: -10 });
    first.setToken(stale);
    await flush(); // second tab receives the shared token
    expect(second.getAccessToken()).toBe(stale);

    const [a, b] = await Promise.all([first.refresh(stale), second.refresh(stale)]);

    expect(calls.count).toBe(1);
    expect(a).toBe(current);
    expect(b).toBe(current);
  });

  it("refreshes again when the token another tab shared is the one that just failed", async () => {
    const { handler, calls } = refreshHandler(() => makeJwt());
    server.use(handler);
    const { tab } = newTab();
    const rejected = makeJwt(); // fresh by expiry, but the server says INVALID_TOKEN
    tab.setToken(rejected);

    const next = await tab.refresh(rejected);

    expect(calls.count).toBe(1);
    expect(next).not.toBe(rejected);
  });
});

describe("forced sign-out", () => {
  const refreshCodes = [
    "INVALID_REFRESH_TOKEN",
    "TOKEN_REUSE_DETECTED",
    "REFRESH_TOKEN_REQUIRED",
    "TOKEN_EXPIRED", // from refresh: the session hit its absolute expiry; never refresh again
    "USER_NOT_FOUND",
  ];

  it.each(refreshCodes)(
    "ends the session in every tab when refresh returns 401 %s",
    async (code) => {
      server.use(refreshFails(401, code));
      protectedMe(() => "never-valid");
      const { tab, name } = newTab();
      const { tab: other } = newTab(name);
      const api = createApiClient({ session: tab });
      tab.setToken(makeJwt({ expInSeconds: -10 }));
      await flush();

      await api.GET("/api/v1/users/me");
      await flush();

      expect(tab.getAccessToken()).toBeNull();
      expect(tab.getState()).toEqual({ status: "signed-out", reason: "ended" });
      expect(other.getAccessToken()).toBeNull();
      expect(other.getState()).toEqual({ status: "signed-out", reason: "ended" });
    },
  );

  it("401 TOKEN_REVOKED refreshes once and retries: an email change keeps the device signed in", async () => {
    let current = "";
    const { handler, calls } = refreshHandler(() => (current = makeJwt()));
    server.use(handler);
    const revoked = makeJwt();
    server.use(
      http.get("*/api/v1/users/me", ({ request }) =>
        request.headers.get("Authorization") === `Bearer ${revoked}`
          ? problem(401, "TOKEN_REVOKED")
          : HttpResponse.json({ status: "success", data: { id: "user-1" } }),
      ),
    );
    const { tab } = newTab();
    const api = createApiClient({ session: tab });
    tab.setToken(revoked);

    const { response } = await api.GET("/api/v1/users/me");

    expect(response.status).toBe(200);
    expect(calls.count).toBe(1);
    expect(tab.getAccessToken()).toBe(current);
    expect(tab.getState().status).toBe("signed-in");
  });

  it("401 TOKEN_REVOKED ends the session when the refresh is refused (session gone)", async () => {
    server.use(
      refreshFails(401, "INVALID_REFRESH_TOKEN"),
      http.get("*/api/v1/users/me", () => problem(401, "TOKEN_REVOKED")),
    );
    const { tab } = newTab();
    const api = createApiClient({ session: tab });
    tab.setToken(makeJwt());

    await api.GET("/api/v1/users/me");
    await flush();

    expect(tab.getAccessToken()).toBeNull();
    expect(tab.getState().status).toBe("signed-out");
  });

  it("retries once: a second 401 after a good refresh ends the session, with no loop", async () => {
    const { handler, calls: refreshCalls } = refreshHandler(() => makeJwt());
    server.use(handler);
    const meCalls = protectedMe(() => "never-valid");
    const { tab } = newTab();
    const api = createApiClient({ session: tab });
    tab.setToken(makeJwt({ expInSeconds: -10 }));

    const { response } = await api.GET("/api/v1/users/me");

    expect(response.status).toBe(401);
    expect(meCalls.count).toBe(2);
    expect(refreshCalls.count).toBe(1);
    expect(tab.getState()).toEqual({ status: "signed-out", reason: "ended" });
  });

  it("cancels the proactive refresh timer when the session ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { handler, calls } = refreshHandler(() => makeJwt());
    server.use(handler);
    const { tab } = newTab();
    tab.setToken(makeJwt({ expInSeconds: 900 }));

    tab.endSession();
    await vi.advanceTimersByTimeAsync(20 * 60_000);

    expect(calls.count).toBe(0);
  });
});

describe("keeps the session", () => {
  it("passes 401 INVALID_CREDENTIALS from re-auth to the caller: no refresh, no sign-out", async () => {
    const { handler, calls } = refreshHandler(() => makeJwt());
    server.use(
      handler,
      http.post("*/api/v1/auth/mfa/totp/setup", () => problem(401, "INVALID_CREDENTIALS")),
    );
    const { tab } = newTab();
    const api = createApiClient({ session: tab });
    const token = makeJwt();
    tab.setToken(token);

    const error = await unwrap(
      api.POST("/api/v1/auth/mfa/totp/setup", { body: { currentPassword: "wrong" } }),
    ).catch((e: unknown) => e);

    expect(isApiProblem(error) && error.code).toBe("INVALID_CREDENTIALS");
    expect(calls.count).toBe(0);
    expect(tab.getState()).toEqual({ status: "signed-in" });
    expect(tab.getAccessToken()).toBe(token);
  });

  it("keeps the session on 503 AUTH_REVOCATION_UNAVAILABLE", async () => {
    const { handler, calls } = refreshHandler(() => makeJwt());
    server.use(
      handler,
      http.get("*/api/v1/users/me", () => problem(503, "AUTH_REVOCATION_UNAVAILABLE")),
    );
    const { tab } = newTab();
    const api = createApiClient({ session: tab });
    tab.setToken(makeJwt());

    const error = await unwrap(api.GET("/api/v1/users/me")).catch((e: unknown) => e);

    expect(isApiProblem(error) && error.code).toBe("AUTH_REVOCATION_UNAVAILABLE");
    expect(calls.count).toBe(0);
    expect(tab.getState()).toEqual({ status: "signed-in" });
  });

  it("keeps the session when refresh is rate limited, and reports Retry-After", async () => {
    server.use(refreshFails(429, "RATE_LIMIT_EXCEEDED", { "Retry-After": "12" }));
    const { tab } = newTab();
    const token = makeJwt({ expInSeconds: -10 });
    tab.setToken(token);

    const error = await tab.refresh(token).catch((e: unknown) => e);

    expect(isApiProblem(error) && error.retryAfterSeconds).toBe(12);
    expect(tab.getState()).toEqual({ status: "signed-in" });
  });

  it("doesn't refresh for a 401 on a call sent without a token (login)", async () => {
    const { handler, calls } = refreshHandler(() => makeJwt());
    server.use(
      handler,
      http.post("*/api/v1/auth/login", () => problem(401, "INVALID_CREDENTIALS")),
    );
    const { tab } = newTab();
    const api = createApiClient({ session: tab });

    const { response } = await api.POST("/api/v1/auth/login", {
      body: { email: "a@example.com", password: "wrong-password" },
    });

    expect(response.status).toBe(401);
    expect(calls.count).toBe(0);
  });
});

describe("boot", () => {
  it("no cookie: signed out quietly, with no 'session ended' and nothing sent to other tabs", async () => {
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
    const { tab: other, name } = newTab();
    other.setToken(makeJwt());
    const { tab } = newTab(name); // opened after: hasn't heard the token

    await tab.boot();
    await flush();

    expect(tab.getState()).toEqual({ status: "signed-out", reason: "boot" });
    expect(other.getState()).toEqual({ status: "signed-in" });
  });

  it("valid cookie: signed in with the new token", async () => {
    const token = makeJwt();
    const { handler } = refreshHandler(() => token);
    server.use(handler);
    const { tab } = newTab();

    await tab.boot();

    expect(tab.getState()).toEqual({ status: "signed-in" });
    expect(tab.getAccessToken()).toBe(token);
  });

  it("hands the refresh's data (the profile) to listeners before boot resolves", async () => {
    const token = makeJwt();
    const user = { id: "u1", fullName: "Priya Raman" };
    server.use(
      http.post("*/api/v1/auth/refresh", () =>
        HttpResponse.json({ status: "success", data: { accessToken: token, user } }),
      ),
    );
    const { tab } = newTab();
    const seen: unknown[] = [];
    tab.onRefreshed((data) => seen.push(data));

    await tab.boot();

    expect(seen).toEqual([{ accessToken: token, user }]);
  });

  it("server unreachable: stays unknown with the error, so the app can offer a retry", async () => {
    server.use(http.post("*/api/v1/auth/refresh", () => HttpResponse.error()));
    const { tab } = newTab();

    await tab.boot();

    const state = tab.getState();
    expect(state.status).toBe("unknown");
    expect(state.status === "unknown" && state.bootError?.code).toBe("NETWORK_ERROR");
  });
});

describe("proactive refresh", () => {
  it("refreshes two minutes before expiry, not before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { handler } = refreshHandler(() => makeJwt({ expInSeconds: 900 }));
    server.use(handler);
    // Count refresh requests when they are sent, not when the mock answers.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const refreshesSent = () =>
      fetchSpy.mock.calls.filter(([input]) =>
        (input instanceof Request ? input.url : input.toString()).endsWith("/api/v1/auth/refresh"),
      ).length;
    const { tab } = newTab();
    tab.setToken(makeJwt({ expInSeconds: 15 * 60 }));

    await vi.advanceTimersByTimeAsync(12 * 60_000 + 58_000);
    expect(refreshesSent()).toBe(0);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(refreshesSent()).toBe(1);
    fetchSpy.mockRestore();
  });
});

describe("sign-out", () => {
  it("logout tells the server, then signs out every tab", async () => {
    const seen: (string | null)[] = [];
    server.use(
      http.post("*/api/v1/auth/logout", ({ request }) => {
        seen.push(request.headers.get("Authorization"));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { tab, name } = newTab();
    const { tab: other } = newTab(name);
    const token = makeJwt();
    tab.setToken(token);
    await flush();

    await tab.logout();
    await flush();

    expect(seen).toEqual([`Bearer ${token}`]);
    expect(tab.getState()).toEqual({ status: "signed-out", reason: "logout" });
    expect(other.getState()).toEqual({ status: "signed-out", reason: "logout" });
  });

  it("logout still signs out locally when the server can't be reached", async () => {
    server.use(http.post("*/api/v1/auth/logout", () => HttpResponse.error()));
    const { tab } = newTab();
    tab.setToken(makeJwt());

    await tab.logout();

    expect(tab.getAccessToken()).toBeNull();
    expect(tab.getState()).toEqual({ status: "signed-out", reason: "logout" });
  });

  it("ignores malformed messages from the channel", async () => {
    const { tab, name } = newTab();
    tab.setToken(makeJwt());
    const intruder = new BroadcastChannel(name);

    intruder.postMessage({ type: "signed-out", reason: "because" });
    intruder.postMessage({ type: "token", token: 42 });
    await flush();
    intruder.close();

    expect(tab.getState()).toEqual({ status: "signed-in" });
  });
});
