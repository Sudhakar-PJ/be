import { expect, request, type APIRequestContext } from "@playwright/test";

import { emailedLink } from "./mail";
import { clientIpHeader } from "./test";
import { totp } from "./totp";
import { BASE_URL } from "./writes";

/*
 * Direct API calls for setting up a scenario, through the Vite proxy like the app. Each helper
 * uses its own request context, so its refresh cookie never mixes with a browser's.
 */

export interface Account {
  email: string;
  password: string;
  fullName: string;
}

/** A fresh account per test: unique per worker and run, so parallel runs never collide. */
export function newAccount(label: string, workerIndex: number): Account {
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    email: `e2e-${label}-w${String(workerIndex)}-${run}@example.com`,
    password: `E2e-${run}-long-enough`,
    fullName: `E2E ${label} ${String(workerIndex)}`,
  };
}

/**
 * POST that waits out the credential rate limit (20/min per IP) once: runs against the dev
 * backend share one IP. Setup only; the journeys themselves never retry.
 */
async function post(
  api: APIRequestContext,
  url: string,
  options: Parameters<APIRequestContext["post"]>[1],
) {
  const first = await api.post(url, options);
  if (first.status() !== 429) return first;
  const wait = Math.min(Number(first.headers()["retry-after"] ?? "30"), 60);
  await new Promise((resolve) => setTimeout(resolve, (wait + 1) * 1000));
  return api.post(url, options);
}

async function withApi<T>(
  account: Account,
  fn: (api: APIRequestContext) => Promise<T>,
): Promise<T> {
  const api = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: clientIpHeader(account.email),
  });
  try {
    return await fn(api);
  } finally {
    await api.dispose();
  }
}

export function signUp(account: Account): Promise<void> {
  return withApi(account, async (api) => {
    const res = await post(api, "/api/v1/auth/signup", { data: account });
    expect(res.status(), await res.text()).toBe(201);
  });
}

/** Turns on TOTP for the account (signing in through the API) and returns its secret. */
export function enableTotp(account: Account): Promise<string> {
  return withApi(account, async (api) => {
    const login = await post(api, "/api/v1/auth/login", {
      data: { email: account.email, password: account.password },
    });
    expect(login.ok(), await login.text()).toBeTruthy();
    const { accessToken } = ((await login.json()) as { data: { accessToken: string } }).data;
    const headers = { Authorization: `Bearer ${accessToken}` };

    const setup = await post(api, "/api/v1/auth/mfa/totp/setup", {
      headers,
      data: { currentPassword: account.password },
    });
    expect(setup.ok(), await setup.text()).toBeTruthy();
    const { secret } = ((await setup.json()) as { data: { secret: string } }).data;

    const enable = await post(api, "/api/v1/auth/mfa/totp/enable", {
      headers,
      data: { code: totp(secret), currentPassword: account.password },
    });
    expect(enable.ok(), await enable.text()).toBeTruthy();
    await api.post("/api/v1/auth/logout", { headers });
    return secret;
  });
}

/** Signs in through the API; returns the bearer header. */
async function signIn(api: APIRequestContext, account: Account) {
  const login = await post(api, "/api/v1/auth/login", {
    data: { email: account.email, password: account.password },
  });
  expect(login.ok(), await login.text()).toBeTruthy();
  const { accessToken } = ((await login.json()) as { data: { accessToken: string } }).data;
  return { Authorization: `Bearer ${accessToken}` };
}

/** Confirms the account's email with the link the worker sent (local stack only). */
export function verifyEmail(account: Account): Promise<void> {
  return withApi(account, async (api) => {
    const link = await emailedLink(account.email, "/verify-email");
    const token = new URL(link, BASE_URL).searchParams.get("token");
    const res = await post(api, "/api/v1/auth/verify-email", { data: { token } });
    expect(res.ok(), await res.text()).toBeTruthy();
  });
}

/**
 * `owner` creates a workspace named `name` and invites `email` to it. The invitation link
 * itself only exists in the email: read it with emailedLink(email, "/invitations/").
 */
export function workspaceWithInvite(
  owner: Account,
  name: string,
  email: string,
  role: "ADMIN" | "MEMBER" | "VIEWER" = "MEMBER",
): Promise<{ id: string }> {
  return withApi(owner, async (api) => {
    const headers = await signIn(api, owner);
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
    const created = await api.post("/api/v1/tenants", { headers, data: { name, slug } });
    expect(created.status(), await created.text()).toBe(201);
    const { id } = ((await created.json()) as { data: { tenant: { id: string } } }).data.tenant;
    const invite = await api.post(`/api/v1/tenants/${id}/invitations`, {
      headers,
      data: { email, role },
    });
    expect(invite.status(), await invite.text()).toBe(201);
    await api.post("/api/v1/auth/logout", { headers });
    return { id };
  });
}

/** `owner` creates a workspace through the API; returns its id. */
export function createWorkspace(owner: Account, name: string): Promise<string> {
  return withApi(owner, async (api) => {
    const headers = await signIn(api, owner);
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
    const created = await api.post("/api/v1/tenants", { headers, data: { name, slug } });
    expect(created.status(), await created.text()).toBe(201);
    const { id } = ((await created.json()) as { data: { tenant: { id: string } } }).data.tenant;
    await api.post("/api/v1/auth/logout", { headers });
    return id;
  });
}

/** The keys of the workspace's projects, as the API lists them. */
export function projectKeys(account: Account, workspaceId: string): Promise<string[]> {
  return withApi(account, async (api) => {
    const headers = { ...(await signIn(api, account)), "X-Tenant-ID": workspaceId };
    const res = await api.get("/api/v1/projects?limit=100", { headers });
    expect(res.ok(), await res.text()).toBeTruthy();
    const body = (await res.json()) as { data: { projects: { key: string }[] } };
    await api.post("/api/v1/auth/logout", { headers });
    return body.data.projects.map((p) => p.key);
  });
}

export interface SeedTask {
  title: string;
  status?: string;
  priority?: string;
}

/** `owner` creates a project with `tasks` (oldest first) through the API; returns its id. */
export function seedProject(
  owner: Account,
  workspaceId: string,
  project: { name: string; key: string },
  tasks: SeedTask[],
): Promise<string> {
  return withApi(owner, async (api) => {
    const headers = { ...(await signIn(api, owner)), "X-Tenant-ID": workspaceId };
    const created = await api.post("/api/v1/projects", {
      headers,
      data: { ...project, visibility: "WORKSPACE" },
    });
    expect(created.status(), await created.text()).toBe(201);
    const { id } = ((await created.json()) as { data: { project: { id: string } } }).data.project;
    for (const task of tasks) {
      const res = await api.post("/api/v1/tasks", { headers, data: { projectId: id, ...task } });
      expect(res.status(), await res.text()).toBe(201);
    }
    await api.post("/api/v1/auth/logout", { headers });
    return id;
  });
}

/** The titles of a project's tasks, newest first, as the API lists them. */
export function taskTitles(
  account: Account,
  workspaceId: string,
  projectId: string,
): Promise<string[]> {
  return withApi(account, async (api) => {
    const headers = { ...(await signIn(api, account)), "X-Tenant-ID": workspaceId };
    const res = await api.get(`/api/v1/tasks?projectId=${projectId}&limit=100`, { headers });
    expect(res.ok(), await res.text()).toBeTruthy();
    const body = (await res.json()) as { data: { items: { title: string }[] } };
    await api.post("/api/v1/auth/logout", { headers });
    return body.data.items.map((t) => t.title);
  });
}

/** One task as the API returns it now (title, priority, version). */
export function getTask(
  account: Account,
  workspaceId: string,
  taskId: string,
): Promise<{ title: string; priority: string; status: string; version: number }> {
  return withApi(account, async (api) => {
    const headers = { ...(await signIn(api, account)), "X-Tenant-ID": workspaceId };
    const res = await api.get(`/api/v1/tasks/${taskId}`, { headers });
    expect(res.ok(), await res.text()).toBeTruthy();
    const body = (await res.json()) as {
      data: { task: { title: string; priority: string; status: string; version: number } };
    };
    await api.post("/api/v1/auth/logout", { headers });
    return body.data.task;
  });
}

/**
 * Waits until the workspace's audit log holds every one of `actions` (the outbox writes entries
 * a moment after the request). Signs in once and polls the API, so a page that shows the log
 * can be opened once instead of reloaded: each reload refreshes the session, and with several
 * workers on one IP the refreshes run into the credential rate limit.
 */
export function waitForAuditActions(
  account: Account,
  workspaceId: string,
  actions: string[],
  timeoutMs = 20_000,
): Promise<void> {
  return withApi(account, async (api) => {
    const headers = await signIn(api, account);
    const deadline = Date.now() + timeoutMs;
    let seen: string[] = [];
    while (Date.now() < deadline) {
      const res = await api.get(`/api/v1/tenants/${workspaceId}/audit-logs`, { headers });
      expect(res.ok(), await res.text()).toBeTruthy();
      const body = (await res.json()) as { data: { items: { action: string }[] } };
      seen = body.data.items.map((item) => item.action);
      if (actions.every((action) => seen.includes(action))) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await api.post("/api/v1/auth/logout", { headers });
    expect(seen, "audit log actions").toEqual(expect.arrayContaining(actions));
  });
}

/**
 * Makes `member` (signed up and verified) a member of `owner`'s workspace with `role`: the
 * owner invites, and the member accepts with the emailed link (local stack only).
 */
export async function addMember(
  owner: Account,
  workspaceId: string,
  member: Account,
  role: "ADMIN" | "MEMBER" | "VIEWER",
): Promise<void> {
  await withApi(owner, async (api) => {
    const headers = await signIn(api, owner);
    const invite = await api.post(`/api/v1/tenants/${workspaceId}/invitations`, {
      headers,
      data: { email: member.email, role },
    });
    expect(invite.status(), await invite.text()).toBe(201);
    await api.post("/api/v1/auth/logout", { headers });
  });
  const link = await emailedLink(member.email, "/invitations/");
  const token = link.split("/invitations/")[1]?.split("?")[0] ?? "";
  await withApi(member, async (api) => {
    const headers = await signIn(api, member);
    const res = await api.post(`/api/v1/invitations/${token}/accept`, { headers });
    expect(res.ok(), await res.text()).toBeTruthy();
    await api.post("/api/v1/auth/logout", { headers });
  });
}

/** The status the API answers to listing projects with an access token (no session). */
export async function projectsStatusWithToken(token: string, workspaceId: string) {
  const api = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await api.get("/api/v1/projects", {
      headers: { Authorization: `Bearer ${token}`, "X-Tenant-ID": workspaceId },
    });
    return res.status();
  } finally {
    await api.dispose();
  }
}
