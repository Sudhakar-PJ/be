import { QueryObserver } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient, unwrap } from "@/lib/api/client";
import { forgetWorkspace, qk } from "@/lib/api/query-keys";
import { createSession, type Session } from "@/lib/api/session";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { server } from "@/test/server";

import { createQueryClient } from "./query-client";

const open: Session[] = [];
function newSession(name: string) {
  const s = createSession({ channelName: name, lockName: name });
  open.push(s);
  return s;
}
afterEach(() => {
  for (const s of open.splice(0)) s.dispose();
});

describe("query client", () => {
  it("drops every cached response when the session ends, in this tab and the others", async () => {
    const here = newSession("qc-1");
    const there = newSession("qc-1");
    const cacheHere = createQueryClient(here);
    const cacheThere = createQueryClient(there);
    here.setToken(makeJwt());
    await new Promise((r) => setTimeout(r, 0));
    cacheHere.setQueryData(qk.me(), { id: "u1" });
    cacheThere.setQueryData(qk.me(), { id: "u1" });

    here.endSession();
    await new Promise((r) => setTimeout(r, 0));

    expect(cacheHere.getQueryCache().getAll()).toHaveLength(0);
    expect(cacheThere.getQueryCache().getAll()).toHaveLength(0);
  });

  it("runs queries only while signed in, unless a query opts in", async () => {
    const session = newSession("qc-enabled");
    const queryClient = createQueryClient(session);
    const fetches: string[] = [];
    const watch = (key: string, options: { enabled?: boolean } = {}) =>
      new QueryObserver(queryClient, {
        queryKey: [key],
        queryFn: () => {
          fetches.push(key);
          return key;
        },
        ...options,
      }).subscribe(() => undefined);
    const tick = () => new Promise((r) => setTimeout(r, 0));

    const stops = [watch("private"), watch("public", { enabled: true })];
    await tick();
    expect(fetches).toEqual(["public"]); // signed out: only the opted-in query ran

    session.setToken(makeJwt());
    stops.push(watch("private"));
    await tick();
    expect(fetches).toContain("private");
    for (const stop of stops) stop();
  });

  it("forgetWorkspace removes only that workspace's queries", () => {
    const queryClient = createQueryClient(newSession("qc-2"));
    queryClient.setQueryData(qk.tasks("w1", { status: "TODO" }), []);
    queryClient.setQueryData(qk.task("w1", "t1"), {});
    queryClient.setQueryData(qk.tasks("w2"), []);
    queryClient.setQueryData(qk.me(), {});

    forgetWorkspace(queryClient, "w1");

    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey);
    expect(keys).toEqual(expect.arrayContaining([qk.tasks("w2"), qk.me()]));
    expect(keys).toHaveLength(2);
  });

  it("reports the problem a query ends with", async () => {
    server.use(http.get("*/api/v1/projects", () => problem(403, "TENANT_ACCESS_DENIED")));
    const session = newSession("qc-3");
    const onProblem = vi.fn();
    const queryClient = createQueryClient(session, { onProblem });
    const api = createApiClient({ session });

    await queryClient
      .query({
        queryKey: qk.projects("w1"),
        queryFn: () =>
          unwrap(api.GET("/api/v1/projects", { params: { header: { "X-Tenant-ID": "w1" } } })),
      })
      .catch(() => undefined);

    expect(onProblem).toHaveBeenCalledWith(
      expect.objectContaining({ code: "TENANT_ACCESS_DENIED" }),
      { source: "query", handledLocally: false },
    );
  });
});

describe("workspace calls", () => {
  it("keeps X-Tenant-ID, Idempotency-Key and the body on the retry after a refresh", async () => {
    let current = "";
    server.use(
      http.post("*/api/v1/auth/refresh", () => {
        current = makeJwt();
        return HttpResponse.json({ status: "success", data: { accessToken: current } });
      }),
    );
    const attempts: { tenant: string | null; key: string | null; body: unknown }[] = [];
    server.use(
      http.post("*/api/v1/projects", async ({ request }) => {
        attempts.push({
          tenant: request.headers.get("X-Tenant-ID"),
          key: request.headers.get("Idempotency-Key"),
          body: await request.json(),
        });
        return request.headers.get("Authorization") === `Bearer ${current}`
          ? HttpResponse.json({ status: "success", data: {} }, { status: 201 })
          : problem(401, "TOKEN_EXPIRED");
      }),
    );
    const session = newSession("t-2");
    session.setToken(makeJwt({ expInSeconds: -10 }));
    const api = createApiClient({ session });

    const { response } = await api.POST("/api/v1/projects", {
      params: { header: { "X-Tenant-ID": "w1", "Idempotency-Key": "k-1" } },
      body: { name: "Platform API", key: "API" },
    });

    expect(response.status).toBe(201);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual({
      tenant: "w1",
      key: "k-1",
      body: { name: "Platform API", key: "API" },
    });
    expect(attempts[0]).toEqual(attempts[1]);
  });
});
