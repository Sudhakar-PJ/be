import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import type { Pat, Webhook, WebhookDelivery, WorkspaceRole } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { memberRow } from "@/test/fixtures/project";
import { userProfile } from "@/test/fixtures/user";
import { workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

const ME = userProfile().id;
const DANA = "0190c7e0-0000-7000-8000-0000000000d1";
const WS = workspaceRow();
const W = WS.id;
const RAW_TOKEN = "pat_live_0123456789abcdef-the-raw-token";
const SECRET = "whsec_the-signing-secret";
const ROTATED = "whsec_the-rotated-secret";

let serial = 0;
const id = () => `0190c7e0-0000-7000-c000-${String(++serial).padStart(12, "0")}`;

function pat(overrides: Partial<Pat> = {}): Pat {
  return {
    id: id(),
    userId: ME,
    name: "CI deploy",
    tokenPreview: "pat_live_ab12...",
    scopes: ["tasks:read"],
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}
function webhook(overrides: Partial<Webhook> = {}): Webhook {
  return {
    id: id(),
    createdBy: ME,
    url: "https://hooks.example.com/docket",
    events: ["*"],
    isActive: true,
    consecutiveFailures: 0,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

interface Call {
  method: string;
  path: string;
  body?: unknown;
  idempotencyKey: string | null;
}
interface Backend {
  pats: Pat[];
  webhooks: Webhook[];
  deliveries: WebhookDelivery[];
  calls: Call[];
  /** The workspace's policy, as GET /tenants reports it. */
  membersCanCreateTokens: boolean;
  /** GET /pats requests: a list refetch shows up here. */
  patLists: number;
  fail?: ((method: string, path: string) => Response | undefined) | undefined;
}

function backend({
  pats = [],
  webhooks = [],
  deliveries = [],
  role = "OWNER",
  membersCanCreateTokens = true,
}: Partial<Backend> & { role?: WorkspaceRole; membersCanCreateTokens?: boolean } = {}): Backend {
  const state: Backend = {
    pats,
    webhooks,
    deliveries,
    calls: [],
    membersCanCreateTokens,
    patLists: 0,
  };
  const record = async (request: Request, path: string) => {
    const body: unknown = await request
      .clone()
      .json()
      .catch(() => undefined);
    state.calls.push({
      method: request.method,
      path,
      body,
      idempotencyKey: request.headers.get("Idempotency-Key"),
    });
    return state.fail?.(request.method, path);
  };
  const ok = (data: unknown, status = 200) =>
    HttpResponse.json({ status: "success", data }, { status });
  const page = { hasNextPage: false, endCursor: null };
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    http.get("*/api/v1/tenants", () =>
      ok({ tenants: [{ ...WS, role, membersCanCreateTokens: state.membersCanCreateTokens }] }),
    ),
    http.get("*/api/v1/tenants/:id/members", () =>
      ok({
        members: [
          memberRow(ME, "Priya Raman", "OWNER"),
          memberRow(DANA, "Dana Whitfield", "MEMBER"),
        ],
      }),
    ),
    http.get("*/api/v1/pats", () => {
      state.patLists++;
      return ok({ pats: state.pats, pageInfo: page });
    }),
    http.post("*/api/v1/pats", async ({ request }) => {
      const failed = await record(request, "pats");
      if (failed) return failed;
      const body = (await request.json()) as Pick<Pat, "name" | "scopes" | "expiresAt">;
      const created = pat({ ...body, tokenPreview: "pat_live_0123..." });
      state.pats.unshift(created);
      return ok({ pat: { ...created, tenantId: W, rawToken: RAW_TOKEN } }, 201);
    }),
    http.delete("*/api/v1/pats/:id", async ({ request, params }) => {
      const failed = await record(request, `pats/${String(params.id)}`);
      if (failed) return failed;
      const target = state.pats.find((p) => p.id === params.id);
      if (target) target.revokedAt = "2026-12-18T10:00:00.000Z";
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("*/api/v1/webhooks", () => ok({ subscriptions: state.webhooks, pageInfo: page })),
    http.post("*/api/v1/webhooks", async ({ request }) => {
      const failed = await record(request, "webhooks");
      if (failed) return failed;
      const body = (await request.json()) as Pick<Webhook, "url" | "events">;
      const created = webhook(body);
      state.webhooks.unshift(created);
      return ok({ subscription: { ...created, tenantId: W, secret: SECRET } }, 201);
    }),
    http.patch("*/api/v1/webhooks/:id", async ({ request, params }) => {
      const failed = await record(request, `webhooks/${String(params.id)}`);
      if (failed) return failed;
      const target = state.webhooks.find((h) => h.id === params.id);
      if (!target) return problem(404, "NOT_FOUND");
      const changes = (await request.json()) as Partial<Webhook>;
      Object.assign(target, changes, changes.isActive ? { consecutiveFailures: 0 } : {});
      return ok({ subscription: { ...target, tenantId: W } });
    }),
    http.post("*/api/v1/webhooks/:id/rotate-secret", async ({ request, params }) => {
      const failed = await record(request, `webhooks/${String(params.id)}/rotate-secret`);
      if (failed) return failed;
      const target = state.webhooks.find((h) => h.id === params.id);
      return ok({ subscription: { ...target, tenantId: W, secret: ROTATED } });
    }),
    http.delete("*/api/v1/webhooks/:id", async ({ request, params }) => {
      const failed = await record(request, `webhooks/${String(params.id)}`);
      if (failed) return failed;
      state.webhooks = state.webhooks.filter((h) => h.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("*/api/v1/webhooks/:id/deliveries", () =>
      ok({ deliveries: state.deliveries, pageInfo: page }),
    ),
  );
  return state;
}

type App = ReturnType<typeof renderApp>;
type User = ReturnType<typeof userEvent.setup>;

/** The secret is in no query's or mutation's state: nothing cached holds it. */
function expectNotCached(app: App, secret: string) {
  const queries = app.queryClient
    .getQueryCache()
    .getAll()
    .map((q) => q.state);
  const mutations = app.queryClient
    .getMutationCache()
    .getAll()
    .map((m) => m.state);
  expect(JSON.stringify({ queries, mutations })).not.toContain(secret);
}

/** Escape is ignored; Done unlocks only after "I've saved it". Returns focus's owner. */
async function acknowledge(user: User, secret: string) {
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(secret)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeVisible();
  const done = within(dialog).getByRole("button", { name: "Done" });
  expect(done).toBeDisabled();
  await user.click(within(dialog).getByRole("checkbox", { name: /I've saved it/ }));
  await user.click(done);
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(screen.queryByText(secret)).toBeNull();
}

async function choose(user: User, label: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
}

/** The create flows type and pick a lot: under a loaded machine they pass 5 seconds. */
const SLOW = 15_000;

const tokensPath = `/w/${W}/settings/tokens`;
const webhooksPath = `/w/${W}/settings/webhooks`;

describe("access tokens", { timeout: SLOW }, () => {
  it("creates a token, shows it once and keeps it out of every cache", async () => {
    const state = backend();
    const user = userEvent.setup();
    const app = renderApp(tokensPath);

    await user.click(await screen.findByRole("button", { name: "New token" }));
    const form = within(await screen.findByRole("dialog", { name: "New access token" }));
    await user.type(form.getByLabelText("Name"), "CI deploy");
    await choose(user, "Expires after", "30 days");
    await choose(user, "Tasks", "Read and write");
    await choose(user, "Projects", "No access");
    await choose(user, "Webhooks", "Read");
    // Members is read-only for tokens: no "Read and write" to choose.
    await user.click(form.getByRole("combobox", { name: "Members" }));
    expect(await screen.findByRole("option", { name: "Read" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Read and write" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "Read" }));
    await user.click(form.getByRole("button", { name: "Create token" }));

    await acknowledge(user, RAW_TOKEN);
    const call = state.calls[0];
    // A key, so a retry can't make a second token (the API never stores the token itself).
    expect(call?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(call?.body).toMatchObject({
      name: "CI deploy",
      scopes: ["tasks:write", "members:read", "webhooks:read"],
    });
    const days =
      (Date.parse((call?.body as { expiresAt: string }).expiresAt) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    expect(screen.getByRole("button", { name: "New token" })).toHaveFocus();
    const list = within(screen.getByRole("list", { name: "Access tokens" }));
    expect(list.getByText("pat_live_0123...")).toBeVisible();
    expect(
      list.getByText(/Tasks: read and write · Members: read · Webhooks: read · made by you/),
    ).toBeVisible();
    expectNotCached(app, RAW_TOKEN);
  });

  it("asks for some access, and offers full access", async () => {
    const state = backend();
    const user = userEvent.setup();
    renderApp(tokensPath);

    await user.click(await screen.findByRole("button", { name: "New token" }));
    const form = within(await screen.findByRole("dialog"));
    await user.type(form.getByLabelText("Name"), "Everything");
    await choose(user, "Tasks", "No access");
    await choose(user, "Projects", "No access");
    await user.click(form.getByRole("button", { name: "Create token" }));
    expect(await form.findByText("Give the token access to at least one area")).toBeVisible();
    expect(state.calls).toEqual([]);

    await user.click(form.getByRole("checkbox", { name: /Full access/ }));
    expect(form.queryByRole("combobox", { name: "Tasks" })).toBeNull();
    await user.click(form.getByRole("button", { name: "Create token" }));
    await acknowledge(user, RAW_TOKEN);
    const body = state.calls[0]?.body as { scopes: string[]; expiresAt: unknown };
    expect(body.scopes).toEqual(["*"]);
    expect(typeof body.expiresAt).toBe("string"); // 90 days, the default
  });

  it("lists everyone's tokens and revokes one", async () => {
    const dana = pat({
      userId: DANA,
      name: "Dana's sync",
      scopes: ["*"],
      lastUsedAt: "2026-12-10T10:00:00.000Z",
    });
    const state = backend({
      pats: [
        dana,
        pat({ name: "Old script", revokedAt: "2026-12-02T10:00:00.000Z" }),
        pat({ name: "Lapsed", expiresAt: "2026-12-05T10:00:00.000Z" }),
      ],
    });
    const user = userEvent.setup();
    renderApp(tokensPath);

    const list = within(await screen.findByRole("list", { name: "Access tokens" }));
    expect(await list.findByText("Full access · made by Dana Whitfield")).toBeVisible();
    expect(list.getByText("Revoked")).toBeVisible();
    expect(list.getByText("Expired")).toBeVisible();
    expect(list.queryByRole("button", { name: "Revoke Old script" })).toBeNull();

    await user.click(list.getByRole("button", { name: "Revoke Dana's sync" }));
    const dialog = within(
      await screen.findByRole("alertdialog", { name: "Revoke “Dana's sync”?" }),
    );
    expect(dialog.getByText(/made by Dana Whitfield, stops working at once/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Revoke token" }));

    expect(await screen.findByText("Dana's sync revoked")).toBeVisible();
    expect(state.calls).toEqual([
      { method: "DELETE", path: `pats/${dana.id}`, body: undefined, idempotencyKey: null },
    ]);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Revoke Dana's sync" })).toBeNull();
    });
    expect(screen.getByRole("heading", { name: "Access tokens", level: 2 })).toHaveFocus();
  });
});

describe("access tokens (lost reply)", () => {
  it("explains a retried create whose token the API won't send again", async () => {
    const state = backend();
    state.fail = (method) =>
      method === "POST" ? problem(409, "IDEMPOTENT_REPLAY_SECRET_WITHHELD") : undefined;
    const user = userEvent.setup();
    renderApp(tokensPath);

    await user.click(await screen.findByRole("button", { name: "New token" }));
    const form = within(await screen.findByRole("dialog", { name: "New access token" }));
    await user.type(form.getByLabelText("Name"), "CI deploy");
    const lists = state.patLists;
    await user.click(form.getByRole("button", { name: "Create token" }));
    expect(await form.findByText(/can't be shown again/)).toBeVisible();
    expect(form.getByText(/revoke it in the list, then create another/)).toBeVisible();
    // Sent once, with a key; the list refetches so the token can be found and revoked.
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => {
      expect(state.patLists).toBeGreaterThan(lists);
    });
    expect(screen.queryByRole("dialog", { name: /Copy your new token/ })).toBeNull();
  });
});

describe("access tokens (members)", () => {
  it("members open settings for their own tokens only", async () => {
    const mine = pat({ name: "My script", scopes: ["tasks:write"] });
    const state = backend({ role: "MEMBER", pats: [mine] });
    const user = userEvent.setup();
    const app = renderApp(`/w/${W}/settings`);

    await waitFor(() => {
      expect(app.location().pathname).toBe(tokensPath);
    });
    const nav = within(await screen.findByRole("navigation", { name: "Settings sections" }));
    expect(nav.getAllByRole("link").map((link) => link.textContent)).toEqual(["Access tokens"]);
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", tokensPath);
    expect(screen.getByText(/A token can never do more than you can/)).toBeVisible();
    const list = within(await screen.findByRole("list", { name: "Access tokens" }));
    expect(list.getByText("Tasks: read and write")).toBeVisible();
    expect(list.queryByText(/made by/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "New token" }));
    const form = within(await screen.findByRole("dialog", { name: "New access token" }));
    expect(form.getAllByRole("combobox").map((box) => box.id)).toEqual([
      "token-expiry",
      "token-tasks",
      "token-projects",
      "token-members",
    ]);
    await user.click(form.getByRole("button", { name: "Cancel" }));

    await user.click(list.getByRole("button", { name: "Revoke My script" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText(/^Anything using it stops working at once\./)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Revoke token" }));
    expect(await screen.findByText("My script revoked")).toBeVisible();
    expect(state.calls.map((call) => call.path)).toEqual([`pats/${mine.id}`]);
  });

  it("viewers see and revoke the tokens they made before, but can't make new ones", async () => {
    const old = pat({ name: "Old script", scopes: ["tasks:read"] });
    const state = backend({ role: "VIEWER", pats: [old] });
    const user = userEvent.setup();
    const app = renderApp(`/w/${W}/settings`);

    await waitFor(() => {
      expect(app.location().pathname).toBe(tokensPath);
    });
    const list = within(await screen.findByRole("list", { name: "Access tokens" }));
    expect(list.getByText("Tasks: read")).toBeVisible();
    expect(screen.queryByRole("button", { name: "New token" })).toBeNull();

    await user.click(list.getByRole("button", { name: "Revoke Old script" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke token" }),
    );
    expect(await screen.findByText("Old script revoked")).toBeVisible();
    expect(state.calls.map((call) => call.path)).toEqual([`pats/${old.id}`]);
  });

  it("hides New token from members when the owners keep tokens to admins", async () => {
    const mine = pat({ name: "My script" });
    backend({ role: "MEMBER", pats: [mine], membersCanCreateTokens: false });
    renderApp(tokensPath);

    const list = within(await screen.findByRole("list", { name: "Access tokens" }));
    expect(screen.queryByRole("button", { name: "New token" })).toBeNull();
    expect(screen.getByText(/allow only owners and admins to make access tokens/)).toBeVisible();
    expect(list.getByRole("button", { name: "Revoke My script" })).toBeVisible();
  });

  it("explains a create the policy refused, then hides New token", async () => {
    const state = backend({ role: "MEMBER" });
    state.fail = (method) => {
      if (method !== "POST") return undefined;
      // The owners changed the policy after the page loaded.
      state.membersCanCreateTokens = false;
      return problem(403, "MEMBER_TOKENS_DISABLED");
    };
    const user = userEvent.setup();
    renderApp(tokensPath);

    await user.click(await screen.findByRole("button", { name: "New token" }));
    const form = within(await screen.findByRole("dialog", { name: "New access token" }));
    await user.type(form.getByLabelText("Name"), "CI deploy");
    await user.click(form.getByRole("button", { name: "Create token" }));
    expect(
      await form.findByText(/allow only owners and admins to make access tokens/),
    ).toBeVisible();
    // No "permission" toast on top: the dialog says why.
    expect(screen.queryByText("You don't have permission to do that")).toBeNull();

    await user.click(form.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByRole("button", { name: "New token" })).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Access tokens", level: 2 })).toHaveFocus();
    });
  });

  it("keeps members out of the owners' and admins' settings pages", async () => {
    backend({ role: "MEMBER" });
    renderApp(webhooksPath);
    expect(await screen.findByText("Only owners and admins can open this page")).toBeVisible();
    expect(screen.getByRole("link", { name: "Access tokens" })).toBeVisible();
  });
});

describe("webhooks", { timeout: SLOW }, () => {
  it("checks the URL, creates a webhook and shows its secret once", async () => {
    const state = backend();
    const user = userEvent.setup();
    const app = renderApp(webhooksPath);

    await user.click(await screen.findByRole("button", { name: "New webhook" }));
    const form = within(await screen.findByRole("dialog", { name: "New webhook" }));
    const url = form.getByLabelText("URL");
    const submit = form.getByRole("button", { name: "Create webhook" });

    await user.type(url, "http://hooks.example.com/docket");
    await user.click(submit);
    expect(await form.findByText("Use an https:// address")).toBeVisible();
    for (const local of [
      "https://localhost:4000/x",
      "https://10.1.2.3/x",
      "https://build.internal/x",
    ]) {
      await user.clear(url);
      await user.type(url, local);
      await user.click(submit);
      expect(await form.findByText(/Use a public address/)).toBeVisible();
    }
    expect(state.calls).toEqual([]);

    await user.clear(url);
    await user.type(url, "https://hooks.example.com/docket");
    await user.click(form.getByRole("checkbox", { name: "All events" }));
    await user.click(form.getByRole("checkbox", { name: "Task created" }));
    await user.click(form.getByRole("checkbox", { name: "Project deleted" }));
    await user.click(submit);

    await acknowledge(user, SECRET);
    expect(state.calls[0]).toEqual({
      method: "POST",
      path: "webhooks",
      body: {
        url: "https://hooks.example.com/docket",
        events: ["task.created", "project.deleted"],
      },
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    });
    expect(screen.getByRole("button", { name: "New webhook" })).toHaveFocus();
    expect(await screen.findByText("Task created, Project deleted")).toBeVisible();
    expectNotCached(app, SECRET);
  });

  it("explains a retried create whose secret the API won't send again", async () => {
    const state = backend();
    state.fail = (method) =>
      method === "POST" ? problem(409, "IDEMPOTENT_REPLAY_SECRET_WITHHELD") : undefined;
    const user = userEvent.setup();
    renderApp(webhooksPath);

    await user.click(await screen.findByRole("button", { name: "New webhook" }));
    const form = within(await screen.findByRole("dialog"));
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/docket");
    await user.click(form.getByRole("button", { name: "Create webhook" }));
    expect(await form.findByText(/rotate its secret from the list/)).toBeVisible();
    expect(state.calls).toHaveLength(1);
  });

  it("puts the server's private-address refusal on the URL", async () => {
    const state = backend();
    state.fail = () => problem(400, "WEBHOOK_URL_NOT_PUBLIC");
    const user = userEvent.setup();
    renderApp(webhooksPath);

    await user.click(await screen.findByRole("button", { name: "New webhook" }));
    const form = within(await screen.findByRole("dialog"));
    await user.type(form.getByLabelText("URL"), "https://127.0.0.1.nip.io/hook");
    await user.click(form.getByRole("button", { name: "Create webhook" }));
    expect(await form.findByText(/Use a public address/)).toBeVisible();
    expect(form.getByLabelText("URL")).toHaveFocus();
  });

  it("puts the server's invalid-URL refusal on the URL", async () => {
    const state = backend();
    state.fail = () => problem(400, "INVALID_WEBHOOK_URL");
    const user = userEvent.setup();
    renderApp(webhooksPath);

    await user.click(await screen.findByRole("button", { name: "New webhook" }));
    const form = within(await screen.findByRole("dialog"));
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/docket");
    await user.click(form.getByRole("button", { name: "Create webhook" }));
    expect(await form.findByText(/Enter a full address/)).toBeVisible();
    expect(form.getByLabelText("URL")).toHaveFocus();
    expect(form.getByLabelText("URL")).toHaveAttribute("aria-invalid", "true");
  });

  it("edits only what changed, and pauses and resumes", async () => {
    const hook = webhook({ events: ["task.created"] });
    const state = backend({ webhooks: [hook] });
    const user = userEvent.setup();
    renderApp(webhooksPath);

    const menu = await screen.findByRole("button", { name: `More actions for ${hook.url}` });
    await user.click(menu);
    await user.click(await screen.findByRole("menuitem", { name: "Edit…" }));
    const form = within(await screen.findByRole("dialog", { name: "Edit webhook" }));
    expect(form.getByLabelText("URL")).toHaveValue(hook.url);
    await user.click(form.getByRole("checkbox", { name: "Task updated" }));
    await user.click(form.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Webhook saved")).toBeVisible();
    expect(state.calls[0]?.body).toEqual({ events: ["task.created", "task.updated"] });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: `More actions for ${hook.url}` })).toHaveFocus();
    });

    await user.click(screen.getByRole("button", { name: `More actions for ${hook.url}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Pause" }));
    expect(await screen.findByText("Webhook paused")).toBeVisible();
    expect(state.calls[1]?.body).toEqual({ isActive: false });
    expect(await screen.findByText("Paused")).toBeVisible();
  });

  it("explains a webhook the API paused, and the deliveries that failed", async () => {
    const hook = webhook({ isActive: false, consecutiveFailures: 10 });
    const delivery = (o: Partial<WebhookDelivery>): WebhookDelivery => ({
      id: id(),
      event: "task.updated",
      payload: { taskId: "t1" },
      responseStatus: null,
      errorMessage: null,
      durationMs: 41,
      attemptNumber: 1,
      deliveredAt: "2026-12-18T09:00:00.000Z",
      ...o,
    });
    backend({
      webhooks: [hook],
      deliveries: [
        delivery({
          errorMessage:
            "SSRF protection blocked delivery: hooks.example.com resolved to private IP 10.0.0.4",
        }),
        delivery({
          responseStatus: 500,
          errorMessage: "Webhook endpoint failed with HTTP 500",
          attemptNumber: 3,
        }),
        delivery({ responseStatus: 200, event: "task.created" }),
      ],
    });
    const user = userEvent.setup();
    renderApp(webhooksPath);

    expect(await screen.findByText(/Paused after 10 failed deliveries in a row/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: `Deliveries to ${hook.url}` }));
    const list = within(await screen.findByRole("list", { name: "Deliveries" }));
    expect(
      list.getByText(/the URL resolved to a private address. The URL must be public/),
    ).toBeVisible();
    expect(list.getByText("Webhook endpoint failed with HTTP 500")).toBeVisible();
    expect(list.getByText("attempt 3")).toBeVisible();
    expect(list.getByText("200")).toBeVisible();
    expect(list.getByText("No response")).toBeVisible();
  });

  it("rotates the secret after confirming, and deletes", async () => {
    const hook = webhook();
    const state = backend({ webhooks: [hook] });
    const user = userEvent.setup();
    const app = renderApp(webhooksPath);

    await user.click(await screen.findByRole("button", { name: `More actions for ${hook.url}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Rotate signing secret…" }));
    const confirm = within(
      await screen.findByRole("alertdialog", { name: "Rotate the signing secret?" }),
    );
    expect(confirm.getByText(/current secret stops working at once/)).toBeVisible();
    await user.click(confirm.getByRole("button", { name: "Rotate secret" }));
    await acknowledge(user, ROTATED);
    expect(state.calls[0]?.path).toBe(`webhooks/${hook.id}/rotate-secret`);
    expectNotCached(app, ROTATED);

    await user.click(screen.getByRole("button", { name: `More actions for ${hook.url}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    await user.click(await screen.findByRole("button", { name: "Delete webhook" }));
    expect(await screen.findByText("Webhook deleted")).toBeVisible();
    expect(await screen.findByText("No webhooks")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Webhooks", level: 2 })).toHaveFocus();
  });
});
