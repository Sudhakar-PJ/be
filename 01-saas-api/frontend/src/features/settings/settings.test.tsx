import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { qk } from "@/lib/api/query-keys";
import type { CustomField, WorkspaceRole } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { memberRow, project as makeProject } from "@/test/fixtures/project";
import { customField } from "@/test/fixtures/task";
import { userProfile } from "@/test/fixtures/user";
import { tenantRow, workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import { validateAuditSearch, type AuditLogEntry } from "./audit-schema";

const ME = userProfile().id;
const P = makeProject({ name: "Platform API", key: "API" });
const OTHER = makeProject({ name: "Mobile app", key: "MOB" });

interface Backend {
  workspace: ReturnType<typeof workspaceRow>;
  fields: CustomField[];
  audit: AuditLogEntry[];
  /** The query strings of each audit-log and projects request. */
  reads: { path: string; query: Record<string, string> }[];
  calls: { method: string; path: string; body?: unknown }[];
  /** Answers a write instead of the in-memory API when it returns a response. */
  fail?: ((method: string, path: string) => Response | undefined) | undefined;
}

function backend({
  role = "OWNER",
  fields = [],
  policies = {},
  audit = [],
  projects = [P, OTHER],
}: {
  role?: WorkspaceRole;
  fields?: CustomField[];
  policies?: Partial<
    Pick<
      ReturnType<typeof workspaceRow>,
      "enforce2fa" | "ssoRequired" | "allowedSsoDomains" | "membersCanCreateTokens"
    >
  >;
  audit?: AuditLogEntry[];
  projects?: ReturnType<typeof makeProject>[];
} = {}): Backend {
  const state: Backend = {
    workspace: { ...workspaceRow({ role }), ...policies },
    fields,
    audit,
    reads: [],
    calls: [],
  };
  const W = state.workspace.id;
  const record = async (request: Request, path: string) => {
    const body: unknown =
      request.method === "DELETE"
        ? undefined
        : await request
            .clone()
            .json()
            .catch(() => undefined);
    state.calls.push({ method: request.method, path, body });
    return state.fail?.(request.method, path);
  };
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    http.get("*/api/v1/tenants", () =>
      HttpResponse.json({ status: "success", data: { tenants: [state.workspace] } }),
    ),
    http.patch("*/api/v1/tenants/:id", async ({ request }) => {
      const failed = await record(request, "tenant");
      if (failed) return failed;
      const { name } = (await request.json()) as { name: string };
      state.workspace = { ...state.workspace, name };
      return HttpResponse.json({ status: "success", data: { tenant: tenantRow(state.workspace) } });
    }),
    http.get("*/api/v1/tenants/:id/members", () =>
      HttpResponse.json({
        status: "success",
        data: { members: [memberRow(ME, "Priya Raman", state.workspace.role)] },
      }),
    ),
    http.patch("*/api/v1/tenants/:id/security", async ({ request }) => {
      const failed = await record(request, "security");
      if (failed) return failed;
      const change = (await request.json()) as Partial<Backend["workspace"]>;
      state.workspace = { ...state.workspace, ...change };
      return HttpResponse.json({ status: "success", data: { tenant: tenantRow(state.workspace) } });
    }),
    http.get("*/api/v1/tenants/:id/audit-logs", ({ request }) => {
      const query = Object.fromEntries(new URL(request.url).searchParams);
      state.reads.push({ path: "audit-logs", query });
      const actions = query.action?.split(",");
      const matching = state.audit.filter(
        (e) =>
          (!actions ||
            actions.some((a) => (a.endsWith(".") ? e.action.startsWith(a) : e.action === a))) &&
          (!query.actorId || e.actor?.id === query.actorId) &&
          (!query.from || e.createdAt >= query.from) &&
          (!query.to || e.createdAt < query.to),
      );
      const start = query.cursor ? Number(query.cursor) : 0;
      const limit = Number(query.limit ?? 50);
      const items = matching.slice(start, start + limit);
      const more = start + limit < matching.length;
      return HttpResponse.json({
        status: "success",
        data: {
          items,
          pageInfo: { hasNextPage: more, endCursor: more ? String(start + limit) : null },
        },
      });
    }),
    http.get("*/api/v1/projects", ({ request }) => {
      const query = Object.fromEntries(new URL(request.url).searchParams);
      state.reads.push({ path: "projects", query });
      const q = query.q?.toLowerCase();
      const found = projects.filter(
        (p) =>
          (!query.status || p.status === query.status) &&
          (!q || p.name.toLowerCase().includes(q) || p.key.toLowerCase().includes(q)),
      );
      const limit = Number(query.limit ?? 50);
      return HttpResponse.json({
        status: "success",
        data: {
          projects: found.slice(0, limit),
          pageInfo: { hasNextPage: found.length > limit, endCursor: null },
        },
      });
    }),
    http.get("*/api/v1/projects/:id", ({ params }) => {
      const found = projects.find((p) => p.id === params.id);
      return found
        ? HttpResponse.json({ status: "success", data: { project: found } })
        : problem(404, "PROJECT_NOT_FOUND");
    }),
    http.get("*/api/v1/projects/:id/members", () =>
      HttpResponse.json({ status: "success", data: { members: [] } }),
    ),
    http.get("*/api/v1/tasks", () =>
      HttpResponse.json({
        status: "success",
        data: { items: [], pageInfo: { hasNextPage: false, endCursor: null } },
      }),
    ),
    http.get("*/api/v1/custom-fields", ({ request }) => {
      expect(request.headers.get("X-Tenant-ID")).toBe(W);
      const projectId = new URL(request.url).searchParams.get("projectId");
      const customFields = projectId
        ? state.fields.filter((f) => f.projectId === null || f.projectId === projectId)
        : state.fields;
      return HttpResponse.json({ status: "success", data: { customFields } });
    }),
    http.post("*/api/v1/custom-fields", async ({ request }) => {
      const failed = await record(request, "custom-fields");
      if (failed) return failed;
      const body = (await request.json()) as Partial<CustomField>;
      const created = customField({ ...body, projectId: body.projectId ?? null });
      state.fields.push(created);
      return HttpResponse.json(
        { status: "success", data: { customField: created } },
        { status: 201 },
      );
    }),
    http.patch("*/api/v1/custom-fields/:id", async ({ request, params }) => {
      const failed = await record(request, `custom-fields/${String(params.id)}`);
      if (failed) return failed;
      const change = (await request.json()) as Partial<CustomField>;
      const current = state.fields.find((f) => f.id === params.id);
      if (!current) return problem(404, "CUSTOM_FIELD_NOT_FOUND");
      const updated = { ...current, ...change };
      state.fields = state.fields.map((f) => (f.id === params.id ? updated : f));
      return HttpResponse.json({ status: "success", data: { customField: updated } });
    }),
    http.delete("*/api/v1/custom-fields/:id", async ({ request, params }) => {
      const failed = await record(request, `custom-fields/${String(params.id)}`);
      if (failed) return failed;
      state.fields = state.fields.filter((f) => f.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return state;
}

const W = workspaceRow().id;
const general = `/w/${W}/settings/general`;
const fieldsPath = `/w/${W}/settings/fields`;

async function choose(user: ReturnType<typeof userEvent.setup>, label: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
}

/** The "Applies to" picker: searches the API, then picks the project (named, then its key). */
async function pickProject(user: ReturnType<typeof userEvent.setup>, search: string, name: string) {
  await user.click(screen.getByRole("combobox", { name: "Applies to" }));
  await user.type(await screen.findByRole("combobox", { name: "Find a project" }), search);
  await user.click(await screen.findByRole("option", { name: new RegExp(`^${name}`) }));
}

describe("workspace settings: general", () => {
  it("renames the workspace everywhere it shows", async () => {
    const state = backend();
    const user = userEvent.setup();
    renderApp(general);

    const name = await screen.findByLabelText("Workspace name");
    expect(name).toHaveValue("Harbor Labs");
    await user.clear(name);
    await user.type(name, "  Harbor Labs EU ");
    await user.click(screen.getByRole("button", { name: "Save name" }));

    expect(await screen.findByText("Workspace renamed")).toBeVisible();
    expect(state.calls).toEqual([
      { method: "PATCH", path: "tenant", body: { name: "Harbor Labs EU" } },
    ]);
    // The sidebar's workspace switcher reads the same list.
    expect(await screen.findByRole("button", { name: /Harbor Labs EU/ })).toBeVisible();
    expect(name).toHaveValue("Harbor Labs EU");
  });

  it("checks the name before sending", async () => {
    const state = backend();
    const user = userEvent.setup();
    renderApp(general);

    const name = await screen.findByLabelText("Workspace name");
    await user.clear(name);
    await user.type(name, "H");
    await user.click(screen.getByRole("button", { name: "Save name" }));

    expect(await screen.findByText("Use at least 2 characters")).toBeVisible();
    expect(name).toHaveFocus();
    expect(state.calls).toEqual([]);
  });

  it("shows admins the security policies read-only", async () => {
    backend({ role: "ADMIN", policies: { enforce2fa: true, membersCanCreateTokens: false } });
    renderApp(general);

    const policies = within(await screen.findByRole("region", { name: "Security" }));
    expect(policies.getByText(/people without it set up can't open the workspace/)).toBeVisible();
    expect(policies.getByText("Not required: people can sign in with a password.")).toBeVisible();
    expect(policies.getByText("Only owners and admins can create new ones.")).toBeVisible();
    expect(policies.getByText("Only owners can change these.")).toBeVisible();
    expect(policies.queryByRole("checkbox")).toBeNull();
    expect(policies.queryByRole("button")).toBeNull();
  });

  it("links the settings sections", async () => {
    backend();
    const user = userEvent.setup();
    const app = renderApp(general);

    const nav = within(await screen.findByRole("navigation", { name: "Settings sections" }));
    await user.click(nav.getByRole("link", { name: "Custom fields" }));
    expect(app.location().pathname).toBe(fieldsPath);
    expect(await screen.findByText("No custom fields yet")).toBeVisible();
  });
});

describe("workspace settings: custom fields", () => {
  it("creates a field that task filters pick up without a reload", async () => {
    const state = backend();
    const user = userEvent.setup();
    const app = renderApp(`/w/${W}/projects/${P.id}`);
    // The project's fields are cached (none yet) before the field exists.
    await screen.findByRole("searchbox", { name: "Search tasks" });
    await waitFor(() => {
      expect(app.queryClient.getQueryData(qk.customFields(W, P.id))).toEqual([]);
    });
    expect(screen.queryByText("Environment:")).toBeNull();

    await app.router.navigate({ to: fieldsPath });
    await user.click(await screen.findByRole("button", { name: "New field" }));
    const dialog = within(await screen.findByRole("dialog", { name: "New custom field" }));
    await user.type(dialog.getByLabelText("Name"), "Environment");
    expect(dialog.getByLabelText("Key")).toHaveValue("environment");
    await choose(user, "Type", "Dropdown");
    await pickProject(user, "platform", "Platform API");
    await user.type(dialog.getByLabelText("Options"), "staging\n  production \n\n");
    await user.click(dialog.getByRole("checkbox", { name: "Required" }));
    await user.click(dialog.getByRole("button", { name: "Create field" }));

    expect(await screen.findByText("Field “Environment” created")).toBeVisible();
    expect(state.calls[0]?.body).toEqual({
      projectId: P.id,
      name: "Environment",
      fieldKey: "environment",
      fieldType: "DROPDOWN",
      options: ["staging", "production"],
      isRequired: true,
    });
    const group = within(await screen.findByRole("list", { name: "Only in Platform API" }));
    expect(group.getByText("Dropdown: staging, production")).toBeVisible();
    expect(group.getByText("Required")).toBeVisible();

    await app.router.navigate({
      to: "/w/$workspaceId/projects/$projectId",
      params: { workspaceId: W, projectId: P.id },
    });
    expect(await screen.findByText("Environment:")).toBeVisible();
  });

  it("keeps the user's own key and refuses one the same tasks already use", async () => {
    const state = backend({
      fields: [customField({ name: "Env", fieldKey: "env", projectId: null })],
    });
    const user = userEvent.setup();
    renderApp(fieldsPath);

    await user.click(await screen.findByRole("button", { name: "New field" }));
    const dialog = within(await screen.findByRole("dialog"));
    const key = dialog.getByLabelText("Key");
    await user.type(key, "env");
    await user.type(dialog.getByLabelText("Name"), "Environment");
    expect(key).toHaveValue("env");
    // A project field would clash with the workspace-wide one on that project's tasks.
    await pickProject(user, "mob", "Mobile app");
    await user.click(dialog.getByRole("button", { name: "Create field" }));

    expect(
      await dialog.findByText("Another field on these tasks already uses this key."),
    ).toBeVisible();
    expect(key).toHaveFocus();
    expect(state.calls).toEqual([]);
  });

  it("checks options and shows the server's key clash on the key", async () => {
    const state = backend();
    state.fail = () => problem(409, "CUSTOM_FIELD_KEY_TAKEN");
    const user = userEvent.setup();
    renderApp(fieldsPath);

    await user.click(await screen.findByRole("button", { name: "New field" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Name"), "9 Story points!");
    expect(dialog.getByLabelText("Key")).toHaveValue("story_points");
    await choose(user, "Type", "Multi-select");
    await user.type(dialog.getByLabelText("Options"), "1\n2\n 1");
    await user.click(dialog.getByRole("button", { name: "Create field" }));
    expect(await dialog.findByText("List each option once")).toBeVisible();
    expect(state.calls).toEqual([]);

    await user.clear(dialog.getByLabelText("Options"));
    await user.type(dialog.getByLabelText("Options"), "1\n2\n3");
    await user.click(dialog.getByRole("button", { name: "Create field" }));
    expect(
      await dialog.findByText("Another field on these tasks already uses this key."),
    ).toBeVisible();
    expect(dialog.getByLabelText("Key")).toHaveFocus();
  });

  it("deletes a field after confirming", async () => {
    const env = customField({ name: "Environment", fieldKey: "env", projectId: null });
    const state = backend({
      fields: [env, customField({ name: "Points", fieldKey: "points", projectId: null })],
    });
    const user = userEvent.setup();
    renderApp(fieldsPath);

    await user.click(await screen.findByRole("button", { name: "Delete field Environment" }));
    const dialog = within(
      await screen.findByRole("alertdialog", { name: "Delete “Environment”?" }),
    );
    await user.click(dialog.getByRole("button", { name: "Delete field" }));

    expect(await screen.findByText("Field “Environment” deleted")).toBeVisible();
    expect(state.calls).toEqual([
      { method: "DELETE", path: `custom-fields/${env.id}`, body: undefined },
    ]);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Delete field Environment" })).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Delete field Points" })).toBeVisible();
  });

  it("says so when the field was already deleted", async () => {
    const env = customField({ name: "Environment", fieldKey: "env", projectId: null });
    const state = backend({ fields: [env] });
    state.fail = () => {
      state.fields = [];
      return problem(404, "CUSTOM_FIELD_NOT_FOUND");
    };
    const user = userEvent.setup();
    renderApp(fieldsPath);

    await user.click(await screen.findByRole("button", { name: "Delete field Environment" }));
    await user.click(await screen.findByRole("button", { name: "Delete field" }));

    expect(await screen.findByText("That field was already deleted")).toBeVisible();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByText("No custom fields yet")).toBeVisible();
  });
});

describe("workspace settings: security policies", () => {
  it("lets owners stop members creating access tokens", async () => {
    const state = backend();
    const user = userEvent.setup();
    renderApp(general);

    const tokens = await screen.findByRole("checkbox", {
      name: "Members can create access tokens",
    });
    expect(tokens).toBeChecked();
    await user.click(tokens);
    await user.click(screen.getByRole("button", { name: "Save security settings" }));

    expect(await screen.findByText("Security settings saved")).toBeVisible();
    expect(state.calls).toEqual([
      { method: "PATCH", path: "security", body: { membersCanCreateTokens: false } },
    ]);
    expect(tokens).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Discard changes" })).toBeNull();
  });

  it("asks before requiring two-step verification and explains a lockout", async () => {
    const state = backend();
    state.fail = () =>
      problem(409, "POLICY_WOULD_LOCK_YOU_OUT", {
        detail:
          "Turn on two-step verification for your account and sign in with it before requiring it for everyone.",
        reason: "2fa",
      });
    const user = userEvent.setup();
    renderApp(general);

    await user.click(
      await screen.findByRole("checkbox", { name: "Require two-step verification" }),
    );
    await user.click(screen.getByRole("button", { name: "Save security settings" }));
    const confirm = within(
      await screen.findByRole("alertdialog", { name: "Require two-step verification?" }),
    );
    expect(confirm.getByText(/without an authenticator app is shut out/)).toBeVisible();
    await user.click(confirm.getByRole("button", { name: "Turn it on" }));

    expect(await screen.findByText("This would lock you out, so nothing was saved")).toBeVisible();
    expect(screen.getByText(/Turn on two-step verification for your account/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Set up two-step verification" })).toHaveAttribute(
      "href",
      "/account/security",
    );
    expect(state.calls).toEqual([
      { method: "PATCH", path: "security", body: { enforce2fa: true } },
    ]);
    expect(state.workspace.enforce2fa).toBe(false);
    // The change stays on screen to fix or discard.
    expect(screen.getByRole("checkbox", { name: "Require two-step verification" })).toBeChecked();
  });

  it("requires single sign-on for the listed domains", async () => {
    const state = backend();
    const user = userEvent.setup();
    renderApp(general);

    expect(screen.queryByLabelText("Allowed email domains")).toBeNull();
    await user.click(await screen.findByRole("checkbox", { name: "Require single sign-on" }));
    const domains = screen.getByLabelText("Allowed email domains");
    await user.type(domains, "Acme.com, not a domain");
    await user.click(screen.getByRole("button", { name: "Save security settings" }));
    expect(await screen.findByText(/“not” isn't a domain/)).toBeVisible();
    expect(state.calls).toEqual([]);

    await user.clear(domains);
    await user.type(domains, "Acme.com, acme.co.uk acme.com");
    await user.click(screen.getByRole("button", { name: "Save security settings" }));
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: "Turn it on" }));

    expect(await screen.findByText("Security settings saved")).toBeVisible();
    expect(state.calls).toEqual([
      {
        method: "PATCH",
        path: "security",
        body: { ssoRequired: true, allowedSsoDomains: ["acme.com", "acme.co.uk"] },
      },
    ]);
  });

  it("says what to do from the lockout's reason, not from the change", async () => {
    const state = backend();
    let reason: "sso" | "domain" | undefined = "sso";
    state.fail = () =>
      problem(409, "POLICY_WOULD_LOCK_YOU_OUT", {
        detail:
          reason === "domain"
            ? "The allowed domains must include your own (example.com)."
            : "Sign in with single sign-on before requiring it for everyone.",
        ...(reason ? { reason } : {}),
      });
    const user = userEvent.setup();
    renderApp(general);

    // Both rules at once: the API says single sign-on is the one in the way.
    await user.click(
      await screen.findByRole("checkbox", { name: "Require two-step verification" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Require single sign-on" }));
    await user.click(screen.getByRole("button", { name: "Save security settings" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Turn it on" }),
    );
    expect(await screen.findByText("This would lock you out, so nothing was saved")).toBeVisible();
    expect(screen.getByText(/back in with single sign-on, then try again/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Set up two-step verification" })).toBeNull();

    // A domain list without your own: the list gets focus to fix it.
    reason = "domain";
    await user.click(screen.getByRole("checkbox", { name: "Require two-step verification" }));
    await user.type(screen.getByLabelText("Allowed email domains"), "acme.com");
    await user.click(screen.getByRole("button", { name: "Save security settings" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Turn it on" }),
    );
    expect(await screen.findByText(/must include your own \(example\.com\)/)).toBeVisible();
    await waitFor(() => {
      expect(screen.getByLabelText("Allowed email domains")).toHaveFocus();
    });
    expect(screen.queryByText(/back in with single sign-on/)).toBeNull();

    // An answer without a reason shows the message alone.
    reason = undefined;
    await user.click(screen.getByRole("button", { name: "Save security settings" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Turn it on" }),
    );
    expect(
      await screen.findByText("Sign in with single sign-on before requiring it for everyone."),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: "Set up two-step verification" })).toBeNull();
    expect(state.workspace.ssoRequired).toBe(false);
  });

  it("puts back the saved policies on discard", async () => {
    const state = backend({ policies: { membersCanCreateTokens: false } });
    const user = userEvent.setup();
    renderApp(general);

    const tokens = await screen.findByRole("checkbox", {
      name: "Members can create access tokens",
    });
    expect(tokens).not.toBeChecked();
    await user.click(tokens);
    expect(tokens).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => {
      expect(tokens).not.toBeChecked();
    });
    expect(state.calls).toEqual([]);
  });
});

describe("workspace settings: editing a custom field", () => {
  it("sends only what changed", async () => {
    const env = customField({
      name: "Env",
      fieldKey: "env",
      fieldType: "DROPDOWN",
      options: ["staging", "production"],
      projectId: null,
    });
    const state = backend({ fields: [env] });
    const user = userEvent.setup();
    renderApp(fieldsPath);

    await user.click(await screen.findByRole("button", { name: "Edit field Env" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Edit “Env”" }));
    const name = await dialog.findByLabelText("Name");
    expect(name).toHaveFocus();
    await user.clear(name);
    await user.type(name, "Environment");
    await user.type(dialog.getByLabelText("Options"), "\npreview");
    await user.click(dialog.getByRole("button", { name: "Save field" }));

    expect(await screen.findByText("Field “Environment” saved")).toBeVisible();
    expect(state.calls).toEqual([
      {
        method: "PATCH",
        path: `custom-fields/${env.id}`,
        body: { name: "Environment", options: ["staging", "production", "preview"] },
      },
    ]);
    expect(await screen.findByText("Dropdown: staging, production, preview")).toBeVisible();
  });

  it("shows which options tasks still use", async () => {
    const env = customField({
      name: "Env",
      fieldKey: "env",
      fieldType: "DROPDOWN",
      options: ["staging", "production"],
      projectId: null,
    });
    const state = backend({ fields: [env] });
    state.fail = () =>
      problem(409, "CUSTOM_FIELD_OPTION_IN_USE", {
        detail: "Tasks still use 'staging'. Change those tasks first, or keep the option.",
      });
    const user = userEvent.setup();
    renderApp(fieldsPath);

    await user.click(await screen.findByRole("button", { name: "Edit field Env" }));
    const dialog = within(await screen.findByRole("dialog"));
    const options = await dialog.findByLabelText("Options");
    await user.clear(options);
    await user.type(options, "production");
    await user.click(dialog.getByRole("button", { name: "Save field" }));

    expect(await dialog.findByText(/Tasks still use 'staging'/)).toBeVisible();
    expect(options).toHaveFocus();
    expect(options).toHaveAttribute("aria-invalid", "true");
  });

  it("closes without a request when nothing changed", async () => {
    const state = backend({ fields: [customField({ name: "Points", projectId: null })] });
    const user = userEvent.setup();
    renderApp(fieldsPath);

    await user.click(await screen.findByRole("button", { name: "Edit field Points" }));
    await user.click(await screen.findByRole("button", { name: "Save field" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(state.calls).toEqual([]);
  });
});

describe("workspace settings: project picker in New field", () => {
  it("searches all projects on the server, archived ones marked", async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      makeProject({ name: `Service ${String(i + 1).padStart(2, "0")}` }),
    );
    const target = makeProject({ name: "Zeta billing", key: "ZETA" });
    const archived = makeProject({ name: "Zeta legacy", key: "ZOLD", status: "ARCHIVED" });
    const state = backend({ projects: [...many, target, archived] });
    const user = userEvent.setup();
    renderApp(fieldsPath);

    await user.click(await screen.findByRole("button", { name: "New field" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Name"), "Cost centre");
    await user.click(dialog.getByRole("combobox", { name: "Applies to" }));
    expect(await screen.findByText(/Showing the first 20/)).toBeVisible();
    expect(screen.queryByRole("option", { name: /Zeta/ })).toBeNull();

    await user.type(screen.getByRole("combobox", { name: "Find a project" }), "zeta");
    const option = await screen.findByRole("option", { name: /^Zeta billing/ });
    expect(await screen.findByRole("option", { name: /^Zeta legacy \(archived\)/ })).toBeVisible();
    expect(screen.queryByRole("option", { name: "All projects" })).toBeNull();
    const lastRead = state.reads.filter((r) => r.path === "projects").at(-1)?.query;
    expect(lastRead).toMatchObject({ q: "zeta" });
    expect(lastRead).not.toHaveProperty("status");
    // Keyboard: the search box moves through the list and Enter picks.
    await user.keyboard("{ArrowDown}{ArrowUp}{Enter}");
    expect(option).not.toBeInTheDocument();
    expect(dialog.getByRole("combobox", { name: "Applies to" })).toHaveTextContent("Zeta billing");

    await user.click(dialog.getByRole("button", { name: "Create field" }));
    expect(await screen.findByText("Field “Cost centre” created")).toBeVisible();
    expect(state.calls[0]?.body).toMatchObject({ projectId: target.id, fieldKey: "cost_centre" });
  });
});

let seq = 0;
function auditEntry(overrides: Partial<AuditLogEntry> = {}): AuditLogEntry {
  seq += 1;
  return {
    id: `0190c7e0-0000-7000-8000-0000000a${String(seq).padStart(4, "0")}`,
    seq,
    action: "task.created",
    actorType: "user",
    actor: { id: ME, fullName: "Priya Raman", email: "priya@example.com" },
    resourceType: "task",
    resourceId: null,
    payload: {},
    ipAddress: null,
    createdAt: "2026-12-20T10:00:00.000Z",
    ...overrides,
  };
}

describe("workspace settings: audit log", () => {
  it("lists what happened, by whom, and loads older entries", async () => {
    const audit = [
      auditEntry({ action: "task.created", payload: { title: "Fix sign-in" } }),
      auditEntry({
        action: "member.role_changed",
        resourceId: ME,
        payload: { from: "ADMIN", to: "MEMBER" },
      }),
      auditEntry({
        action: "workspace.security_policy_updated",
        payload: {
          before: { enforce2fa: false, membersCanCreateTokens: true, allowedSsoDomains: [] },
          after: { enforce2fa: true, membersCanCreateTokens: true, allowedSsoDomains: [] },
        },
      }),
      auditEntry({ action: "pat.created", actorType: "pat", payload: { name: "CI" } }),
      auditEntry({ action: "something.new", actor: null }),
      ...Array.from({ length: 50 }, (_, i) =>
        auditEntry({
          action: "task.deleted",
          createdAt: `2026-12-0${String((i % 9) + 1)}T08:00:00.000Z`,
        }),
      ),
    ];
    const state = backend({ audit });
    const user = userEvent.setup();
    renderApp(`/w/${W}/settings/audit`);

    const log = within(await screen.findByRole("list", { name: "Audit log" }));
    expect(log.getByText("created task “Fix sign-in”")).toBeVisible();
    expect(log.getByText("changed Priya Raman's role")).toBeVisible();
    expect(log.getByText("From admin to member")).toBeVisible();
    expect(log.getByText("Two-step verification required")).toBeVisible();
    expect(log.getByText("Through an access token")).toBeVisible();
    expect(log.getByText("A former member")).toBeVisible();
    expect(log.getByText("did “something.new”")).toBeVisible();
    expect(log.getAllByRole("listitem")).toHaveLength(50);

    await user.click(screen.getByRole("button", { name: "Load older" }));
    await waitFor(() => {
      expect(log.getAllByRole("listitem")).toHaveLength(55);
    });
    expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
    expect(state.reads.filter((r) => r.path === "audit-logs").at(-1)?.query.cursor).toBe("50");
  });

  it("filters by kind of change and by person, in the URL", async () => {
    const state = backend({
      audit: [
        auditEntry({ action: "task.created", payload: { title: "Fix sign-in" } }),
        auditEntry({ action: "webhook.deleted" }),
      ],
    });
    const user = userEvent.setup();
    const app = renderApp(`/w/${W}/settings/audit`);

    await screen.findByText("created task “Fix sign-in”");
    await user.click(screen.getByRole("button", { name: "Show Everything" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Webhooks" }));
    expect(await screen.findByText("deleted a webhook")).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByText("created task “Fix sign-in”")).toBeNull();
    });
    expect(app.location().search).toMatchObject({ action: "webhook." });
    expect(state.reads.at(-1)?.query).toMatchObject({ action: "webhook." });

    // Several kinds at once: the menu stays open, the API gets them comma-separated.
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Tasks" }));
    expect(await screen.findByText("created task “Fix sign-in”")).toBeVisible();
    expect(app.location().search).toMatchObject({ action: "task.,webhook." });
    expect(state.reads.at(-1)?.query).toMatchObject({ action: "task.,webhook." });
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Show Tasks, Webhooks" })).toBeVisible();

    await choose(user, "Done by", "Priya Raman");
    await waitFor(() => {
      expect(state.reads.at(-1)?.query).toMatchObject({ action: "task.,webhook.", actorId: ME });
    });

    await user.click(screen.getByRole("button", { name: "Show Tasks, Webhooks" }));
    await user.click(await screen.findByRole("menuitem", { name: "Everything" }));
    await waitFor(() => {
      expect(state.reads.at(-1)?.query).not.toHaveProperty("action");
    });
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Show Everything" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Invitations" }));
    expect(await screen.findByText("Nothing matches these filters")).toBeVisible();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("created task “Fix sign-in”")).toBeVisible();
    expect(app.location().search).toEqual({});
  });

  it("narrows to a range of days, the last one included, in the URL", async () => {
    const at = (y: number, m: number, d: number, h: number) =>
      new Date(y, m - 1, d, h).toISOString();
    const state = backend({
      audit: [
        auditEntry({
          action: "task.created",
          payload: { title: "Late" },
          createdAt: at(2026, 12, 21, 23),
        }),
        auditEntry({
          action: "task.created",
          payload: { title: "Middle" },
          createdAt: at(2026, 12, 10, 12),
        }),
        auditEntry({
          action: "task.created",
          payload: { title: "Early" },
          createdAt: at(2026, 12, 1, 0),
        }),
      ],
    });
    const user = userEvent.setup();
    const app = renderApp(`/w/${W}/settings/audit?from=2026-12-10&to=2026-12-21`);

    expect(await screen.findByText("created task “Late”")).toBeVisible();
    expect(screen.getByText("created task “Middle”")).toBeVisible();
    expect(screen.queryByText("created task “Early”")).toBeNull();
    // Local midnight of the first day, up to local midnight after the last.
    expect(state.reads.at(-1)?.query).toMatchObject({
      from: new Date(2026, 11, 10).toISOString(),
      to: new Date(2026, 11, 22).toISOString(),
    });
    expect(screen.getByLabelText("From")).toHaveValue("2026-12-10");
    expect(screen.getByLabelText("To")).toHaveAttribute("min", "2026-12-10");

    const from = screen.getByLabelText("From");
    await user.clear(from);
    await waitFor(() => {
      expect(app.location().search).not.toHaveProperty("from");
    });
    expect(await screen.findByText("created task “Early”")).toBeVisible();
    expect(state.reads.at(-1)?.query).not.toHaveProperty("from");
  });

  it("drops a range that ends before it starts, and days that don't exist", () => {
    expect(validateAuditSearch({ from: "2026-12-10", to: "2026-12-09" })).toEqual({
      action: undefined,
      actor: undefined,
      from: "2026-12-10",
      to: undefined,
    });
    expect(
      validateAuditSearch({ from: "2026-02-31", to: "soon", action: "task.,nope,pat.,task." }),
    ).toEqual({
      action: "task.,pat.",
      actor: undefined,
      from: undefined,
      to: undefined,
    });
    // Links from before several kinds were allowed still work.
    expect(validateAuditSearch({ action: "webhook." }).action).toBe("webhook.");
  });

  it("is a settings tab for admins only", async () => {
    backend({ role: "MEMBER" });
    renderApp(`/w/${W}/settings/audit`);
    expect(await screen.findByText("Only owners and admins can open this page")).toBeVisible();
    const nav = within(screen.getByRole("navigation", { name: "Settings sections" }));
    expect(nav.queryByRole("link", { name: "Audit log" })).toBeNull();
  });
});
