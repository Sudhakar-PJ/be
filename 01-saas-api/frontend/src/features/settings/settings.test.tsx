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

const ME = userProfile().id;
const P = makeProject({ name: "Platform API", key: "API" });
const OTHER = makeProject({ name: "Mobile app", key: "MOB" });

interface Backend {
  workspace: ReturnType<typeof workspaceRow>;
  fields: CustomField[];
  calls: { method: string; path: string; body?: unknown }[];
  /** Answers a write instead of the in-memory API when it returns a response. */
  fail?: ((method: string, path: string) => Response | undefined) | undefined;
}

function backend({
  role = "OWNER",
  fields = [],
  policies = {},
}: {
  role?: WorkspaceRole;
  fields?: CustomField[];
  policies?: { enforce2fa?: boolean; ssoRequired?: boolean };
} = {}): Backend {
  const state: Backend = {
    workspace: { ...workspaceRow({ role }), ...policies },
    fields,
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
    http.get("*/api/v1/projects", () =>
      HttpResponse.json({
        status: "success",
        data: { projects: [P, OTHER], pageInfo: { hasNextPage: false, endCursor: null } },
      }),
    ),
    http.get("*/api/v1/projects/:id", ({ params }) => {
      const found = [P, OTHER].find((p) => p.id === params.id);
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

  it("shows the security policies read-only", async () => {
    backend({ policies: { enforce2fa: true } });
    renderApp(general);

    const policies = within(await screen.findByRole("region", { name: "Security" }));
    expect(policies.getByText(/members without an authenticator app can't open/)).toBeVisible();
    expect(policies.getByText("Not required: members can sign in with a password.")).toBeVisible();
    expect(policies.getByText("These can't be changed in the app yet.")).toBeVisible();
    expect(policies.queryByRole("switch")).toBeNull();
    expect(policies.queryByRole("checkbox")).toBeNull();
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
    await choose(user, "Applies to", "Platform API");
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
    await choose(user, "Applies to", "Mobile app");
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
