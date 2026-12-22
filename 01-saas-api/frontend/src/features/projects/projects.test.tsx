import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import type { Project, WorkspaceRole } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { memberRow, project } from "@/test/fixtures/project";
import { userProfile } from "@/test/fixtures/user";
import { tenantRow, workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import { suggestKey } from "./project-key";

/** The item at `i`, failing the test if it's missing. */
function nth<T>(list: readonly T[], i: number): T {
  const item = list[i];
  if (item === undefined)
    throw new Error(`No item ${String(i)} in a list of ${String(list.length)}`);
  return item;
}

const ME = userProfile().id;
const DANA = "0190c7e0-0000-7000-8000-0000000000d1";
const JO = "0190c7e0-0000-7000-8000-0000000000d2";
const WS = workspaceRow();
const W = WS.id;

interface Backend {
  projects: Project[];
  members: Record<string, ReturnType<typeof memberRow>[]>;
  creates: { body: unknown; key: string | null }[];
  patches: unknown[];
  requests: string[];
  /** The query string of every project list request. */
  lists: URLSearchParams[];
  create?: (body: Record<string, unknown>) => Response | undefined;
  patch?: () => Response | undefined;
}

/** Signed in with `role` in Harbor Labs, against an in-memory projects API. */
function backend(role: WorkspaceRole, projects: Project[] = []): Backend {
  const state: Backend = {
    projects,
    members: {},
    creates: [],
    patches: [],
    requests: [],
    lists: [],
  };
  const find = (id: unknown) =>
    nth(
      state.projects.filter((p) => p.id === id),
      0,
    );
  const save = (next: Project) => {
    state.projects = state.projects.map((p) => (p.id === next.id ? next : p));
    return HttpResponse.json({ status: "success", data: { project: next } });
  };
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    http.get("*/api/v1/tenants", () =>
      HttpResponse.json({ status: "success", data: { tenants: [{ ...WS, role }] } }),
    ),
    http.get("*/api/v1/tenants/:id", () =>
      HttpResponse.json({
        status: "success",
        data: {
          tenant: { ...tenantRow(WS), memberCount: 3, projectCount: state.projects.length },
        },
      }),
    ),
    http.get("*/api/v1/tenants/:id/members", () =>
      HttpResponse.json({
        status: "success",
        data: {
          members: [
            memberRow(ME, "Priya Raman", role),
            memberRow(DANA, "Dana Whitfield", "MEMBER"),
            memberRow(JO, "Jo", "VIEWER"),
          ],
        },
      }),
    ),
    http.get("*/api/v1/projects", ({ request }) => {
      expect(request.headers.get("X-Tenant-ID")).toBe(W);
      const url = new URL(request.url);
      const q = url.searchParams;
      state.lists.push(q);
      const text = q.get("q")?.toLowerCase();
      const matching = state.projects.filter(
        (p) =>
          (!q.get("status") || p.status === q.get("status")) &&
          (!text || p.name.toLowerCase().includes(text) || p.key.toLowerCase().includes(text)),
      );
      const limit = Number(q.get("limit"));
      const start = Number(q.get("cursor") ?? "0");
      const page = matching.slice(start, start + limit);
      const more = start + limit < matching.length;
      return HttpResponse.json({
        status: "success",
        data: {
          projects: page,
          pageInfo: { hasNextPage: more, endCursor: more ? String(start + limit) : null },
        },
      });
    }),
    http.post("*/api/v1/projects", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      state.creates.push({ body, key: request.headers.get("Idempotency-Key") });
      const override = state.create?.(body);
      if (override) return override;
      const created = project({
        name: body.name as string,
        key: body.key as string,
        leadId: ME,
        visibility: body.visibility as Project["visibility"],
      });
      state.projects = [created, ...state.projects];
      return HttpResponse.json({ status: "success", data: { project: created } }, { status: 201 });
    }),
    // A new project lands on its (empty) task list.
    http.get("*/api/v1/tasks", () =>
      HttpResponse.json({
        status: "success",
        data: { items: [], pageInfo: { hasNextPage: false, endCursor: null } },
      }),
    ),
    http.get("*/api/v1/custom-fields", () =>
      HttpResponse.json({ status: "success", data: { customFields: [] } }),
    ),
    http.get("*/api/v1/projects/:id", ({ params }) => {
      const found = state.projects.find((p) => p.id === params.id);
      return found
        ? HttpResponse.json({ status: "success", data: { project: found } })
        : problem(404, "PROJECT_NOT_FOUND");
    }),
    http.patch("*/api/v1/projects/:id", async ({ params, request }) => {
      const body = (await request.json()) as Partial<Project>;
      state.patches.push(body);
      const override = state.patch?.();
      if (override) return override;
      return save({ ...find(params.id), ...body });
    }),
    http.post("*/api/v1/projects/:id/archive", ({ params }) => {
      state.requests.push("archive");
      return save({ ...find(params.id), status: "ARCHIVED" });
    }),
    http.post("*/api/v1/projects/:id/unarchive", ({ params }) => {
      state.requests.push("unarchive");
      return save({ ...find(params.id), status: "ACTIVE" });
    }),
    http.delete("*/api/v1/projects/:id", ({ params }) => {
      state.requests.push("delete");
      state.projects = state.projects.filter((p) => p.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("*/api/v1/projects/:id/members", ({ params }) =>
      HttpResponse.json({
        status: "success",
        data: { members: state.members[params.id as string] ?? [] },
      }),
    ),
    http.post("*/api/v1/projects/:id/members", async ({ params, request }) => {
      const body = (await request.json()) as { userId: string; role: string };
      const id = params.id as string;
      const name = body.userId === DANA ? "Dana Whitfield" : "Jo";
      state.members[id] = [...(state.members[id] ?? []), memberRow(body.userId, name, body.role)];
      return HttpResponse.json(
        { status: "success", message: "Project member added" },
        { status: 201 },
      );
    }),
    http.delete("*/api/v1/projects/:id/members/:userId", ({ params }) => {
      const id = params.id as string;
      state.members[id] = (state.members[id] ?? []).filter((m) => m.userId !== params.userId);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return state;
}

const listPath = `/w/${W}/projects`;
const pagePath = (p: Project) => `/w/${W}/projects/${p.id}`;
const aboutPath = (p: Project) => `${pagePath(p)}/about`;

describe("project list", () => {
  it("shows key, name, lead and status, with archived and private projects marked", async () => {
    const api = project({ name: "Platform API", key: "API", leadId: DANA });
    backend("MEMBER", [
      api,
      project({ name: "Old site", key: "WEB", status: "ARCHIVED" }),
      project({ name: "Payroll", key: "PAY", visibility: "PRIVATE", leadId: "gone" }),
    ]);
    renderApp(listPath);

    await screen.findByRole("link", { name: "Platform API" });
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    const [first, archived, payroll] = rows.map((row) => within(row));
    expect(first?.getByText("API")).toBeVisible();
    expect(await first?.findByText("Dana Whitfield")).toBeVisible();
    expect(archived?.getByText("Archived")).toBeVisible();
    expect(payroll?.getByLabelText("Private")).toBeInTheDocument();
    expect(await payroll?.findByText("Former member")).toBeVisible();
    expect(first?.getByRole("link", { name: "Platform API" })).toHaveAttribute(
      "href",
      pagePath(api),
    );
  });

  it("filters by status and searches by name or key, both kept in the URL", async () => {
    const state = backend("MEMBER", [
      project({ name: "Platform API", key: "API" }),
      project({ name: "Old site", key: "WEB", status: "ARCHIVED" }),
      project({ name: "Payroll", key: "PAY" }),
    ]);
    const user = userEvent.setup();
    const app = renderApp(listPath);
    await screen.findByRole("link", { name: "Old site" });
    // Every project to begin with, whatever its status.
    expect(state.lists[0]?.has("status")).toBe(false);

    await user.click(screen.getByRole("combobox", { name: "Status" }));
    await user.click(await screen.findByRole("option", { name: "Archived" }));
    await waitFor(() => {
      expect(screen.queryByRole("link", { name: "Payroll" })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("link", { name: "Old site" })).toBeVisible();
    expect(state.lists.at(-1)?.get("status")).toBe("ARCHIVED");
    expect(app.location().search).toEqual({ status: "archived" });

    await user.click(screen.getByRole("combobox", { name: "Status" }));
    await user.click(await screen.findByRole("option", { name: "Active" }));
    await user.type(screen.getByRole("searchbox", { name: "Search projects" }), "pay");
    await waitFor(() => {
      expect(app.location().search).toEqual({ status: "active", q: "pay" });
    });
    expect(await screen.findByRole("link", { name: "Payroll" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Platform API" })).not.toBeInTheDocument();
    expect(state.lists.at(-1)?.get("q")).toBe("pay");
    expect(state.lists.at(-1)?.get("status")).toBe("ACTIVE");
  });

  it("reads its filters from a shared link, and says when nothing matches", async () => {
    const state = backend("MEMBER", [project({ name: "Platform API", key: "API" })]);
    const user = userEvent.setup();
    const app = renderApp(`${listPath}?status=archived&q=zzz&bogus=1`);

    expect(await screen.findByText("No projects match")).toBeVisible();
    expect(screen.getByRole("searchbox", { name: "Search projects" })).toHaveValue("zzz");
    expect(state.lists[0]?.get("status")).toBe("ARCHIVED");
    expect(state.lists[0]?.get("q")).toBe("zzz");

    await user.click(screen.getByRole("button", { name: "Show all projects" }));
    expect(await screen.findByRole("link", { name: "Platform API" })).toBeVisible();
    expect(app.location().search).toEqual({});
    expect(screen.getByRole("searchbox", { name: "Search projects" })).toHaveValue("");
  });

  it("loads more pages on request", async () => {
    const many = Array.from({ length: 55 }, (_, i) =>
      project({ name: `Project ${String(i + 1)}`, key: `P${String(i + 1)}` }),
    );
    backend("MEMBER", many);
    const user = userEvent.setup();
    renderApp(listPath);

    const table = await screen.findByRole("table");
    await waitFor(() => {
      expect(within(table).getAllByRole("row")).toHaveLength(51);
    });
    await user.click(screen.getByRole("button", { name: "Show more projects" }));
    await waitFor(() => {
      expect(within(table).getAllByRole("row")).toHaveLength(56);
    });
    expect(screen.queryByRole("button", { name: "Show more projects" })).not.toBeInTheDocument();
  });

  it("offers a first project to members, and explains the empty list to viewers", async () => {
    backend("MEMBER");
    const view = renderApp(listPath);
    expect(await screen.findByText(/Create one to start tracking work/)).toBeVisible();
    expect(screen.getAllByRole("button", { name: "New project" })).toHaveLength(2);
    view.view.unmount();

    backend("VIEWER");
    renderApp(listPath);
    expect(await screen.findByText(/once a teammate creates one/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "New project" })).not.toBeInTheDocument();
  });
});

describe("create", () => {
  async function openCreate(role: WorkspaceRole = "MEMBER") {
    const state = backend(role);
    const user = userEvent.setup();
    const app = renderApp(listPath);
    await user.click(nth(await screen.findAllByRole("button", { name: "New project" }), 0));
    const dialog = await screen.findByRole("dialog", { name: "New project" });
    return { state, user, app, dialog };
  }

  it("suggests a key from the name until the key is edited", async () => {
    const { user, dialog } = await openCreate();
    const name = within(dialog).getByLabelText("Name");
    const key = within(dialog).getByLabelText("Key");

    await user.type(name, "Customer Portal Redesign");
    expect(key).toHaveValue("CPR");
    await user.clear(key);
    await user.type(key, "web2");
    expect(key).toHaveValue("WEB2");
    await user.type(name, " v2");
    expect(key).toHaveValue("WEB2");
  });

  it("creates the project with an Idempotency-Key, then opens it", async () => {
    const { state, user, app, dialog } = await openCreate();
    await user.type(within(dialog).getByLabelText("Name"), "Platform API");
    await user.click(within(dialog).getByLabelText("Private project"));
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));

    await waitFor(() => {
      expect(app.location().pathname).toMatch(new RegExp(`^/w/${W}/projects/[^/]+$`));
    });
    expect(state.creates).toHaveLength(1);
    expect(nth(state.creates, 0).body).toEqual({
      name: "Platform API",
      key: "PA",
      visibility: "PRIVATE",
    });
    expect(nth(state.creates, 0).key).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByRole("heading", { name: "Platform API" })).toBeVisible();
  });

  it("a double-clicked create sends one request", async () => {
    const { state, user, dialog } = await openCreate();
    await user.type(within(dialog).getByLabelText("Name"), "Platform API");
    await user.dblClick(within(dialog).getByRole("button", { name: "Create project" }));

    await screen.findByRole("heading", { name: "Platform API" });
    expect(state.creates).toHaveLength(1);
  });

  it("retries with the same key while the first attempt is still running", async () => {
    const { state, user, dialog } = await openCreate();
    let first = true;
    state.create = () => {
      if (!first) return undefined;
      first = false;
      return problem(409, "IDEMPOTENCY_IN_FLIGHT");
    };
    await user.type(within(dialog).getByLabelText("Name"), "Platform API");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));

    expect(
      await screen.findByRole("heading", { name: "Platform API" }, { timeout: 3000 }),
    ).toBeVisible();
    expect(state.creates).toHaveLength(2);
    expect(nth(state.creates, 1).key).toBe(nth(state.creates, 0).key);
  });

  it("shows a taken key on the key field, and keeps the same key for the retry", async () => {
    const { state, user, dialog } = await openCreate();
    state.create = (body) =>
      body.key === "PA" ? problem(409, "PROJECT_KEY_ALREADY_EXISTS") : undefined;
    await user.type(within(dialog).getByLabelText("Name"), "Platform API");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));

    expect(
      await within(dialog).findByText(
        "Another project in this workspace uses this key. Try a different one.",
      ),
    ).toBeVisible();
    expect(within(dialog).getByLabelText("Key")).toHaveFocus();

    await user.clear(within(dialog).getByLabelText("Key"));
    await user.type(within(dialog).getByLabelText("Key"), "PAPI");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));
    await screen.findByRole("heading", { name: "Platform API" });
    expect(state.creates.map((c) => c.key)).toEqual([
      nth(state.creates, 0).key,
      nth(state.creates, 0).key,
    ]);
  });

  it("checks the key before sending", async () => {
    const { state, user, dialog } = await openCreate();
    await user.type(within(dialog).getByLabelText("Name"), "Platform API");
    await user.clear(within(dialog).getByLabelText("Key"));
    await user.type(within(dialog).getByLabelText("Key"), "A");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));

    expect(
      await within(dialog).findByText("Use 2–10 capital letters or digits, like API or WEB2"),
    ).toBeVisible();
    expect(state.creates).toHaveLength(0);
  });
});

describe("project page", () => {
  it("says a deleted or private project isn't available", async () => {
    backend("MEMBER");
    renderApp(`/w/${W}/projects/0190c7e0-0000-7000-8000-00000000ffff`);
    expect(await screen.findByText("This project isn't available")).toBeVisible();
    expect(screen.getByRole("link", { name: "All projects" })).toHaveAttribute("href", listPath);
  });

  it("gives viewers no actions", async () => {
    const p = project({ name: "Platform API" });
    backend("VIEWER", [p]);
    renderApp(aboutPath(p));
    await screen.findByRole("heading", { name: "Platform API" });
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Archive" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
  });

  it("lets a member who isn't the lead edit the name, but not visibility or lead", async () => {
    const p = project({ name: "Platform API", leadId: DANA, description: "Public API" });
    const state = backend("MEMBER", [p]);
    const user = userEvent.setup();
    renderApp(aboutPath(p));

    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit project" });
    expect(within(dialog).getByLabelText("Private project")).toBeDisabled();
    expect(within(dialog).getByRole("combobox", { name: "Lead" })).toBeDisabled();

    const name = within(dialog).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Public API");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("heading", { name: "Public API" })).toBeVisible();
    expect(state.patches).toEqual([{ name: "Public API" }]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lets the project lead change visibility", async () => {
    const p = project({ name: "Platform API", leadId: ME });
    const state = backend("MEMBER", [p]);
    const user = userEvent.setup();
    renderApp(aboutPath(p));

    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit project" });
    await user.click(within(dialog).getByLabelText("Private project"));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Private")).toBeVisible();
    expect(state.patches).toEqual([{ visibility: "PRIVATE" }]);
  });

  it("explains PROJECT_LEAD_REQUIRED if the server refuses", async () => {
    const p = project({ name: "Platform API", leadId: ME });
    const state = backend("MEMBER", [p]);
    state.patch = () => problem(403, "PROJECT_LEAD_REQUIRED");
    const user = userEvent.setup();
    renderApp(aboutPath(p));

    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit project" });
    await user.click(within(dialog).getByLabelText("Private project"));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));

    expect(
      await within(dialog).findByText(
        "Only workspace admins or the project lead can change visibility or the lead.",
      ),
    ).toBeVisible();
  });

  it("archives with an undo, and unarchives", async () => {
    const p = project({ name: "Platform API" });
    const state = backend("ADMIN", [p]);
    const user = userEvent.setup();
    renderApp(aboutPath(p));

    await user.click(await screen.findByRole("button", { name: "Archive" }));
    expect(await screen.findByText("Platform API archived")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Unarchive" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("button", { name: "Archive" })).toBeVisible();
    expect(state.requests).toEqual(["archive", "unarchive"]);
  });

  it("deletes only after the key is typed, then returns to the list", async () => {
    const p = project({ name: "Platform API", key: "API" });
    const state = backend("ADMIN", [p]);
    const user = userEvent.setup();
    const app = renderApp(aboutPath(p));

    await user.click(await screen.findByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    const confirm = within(dialog).getByRole("button", { name: "Delete project" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Project key"), "ap");
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Project key"), "i");
    await user.click(confirm);

    expect(await screen.findByText("Platform API moved to the trash")).toBeInTheDocument();
    await waitFor(() => {
      expect(app.location().pathname).toBe(listPath);
    });
    expect(state.requests).toEqual(["delete"]);
  });

  it("lets admins add and remove project members", async () => {
    const p = project({ name: "Platform API" });
    const state = backend("ADMIN", [p]);
    state.members[p.id] = [memberRow(ME, "Priya Raman", "LEAD")];
    const user = userEvent.setup();
    renderApp(aboutPath(p));

    const members = await screen.findByRole("region", { name: "Members" });
    expect(await within(members).findByText("Priya Raman")).toBeVisible();
    await user.click(within(members).getByRole("combobox", { name: "Add a member" }));
    await user.click(await screen.findByRole("option", { name: "Dana Whitfield" }));
    await user.click(within(members).getByRole("button", { name: "Add" }));
    await user.click(await within(members).findByRole("button", { name: "Remove Dana Whitfield" }));
    await waitFor(() => {
      expect(
        within(members).queryByRole("button", { name: "Remove Dana Whitfield" }),
      ).not.toBeInTheDocument();
    });
  });
});

describe("suggestKey", () => {
  it.each([
    ["Platform API", "PA"],
    ["Customer Portal Redesign", "CPR"],
    ["Billing", "BILL"],
    ["Café Ops", "CO"],
    ["a b c d e f", "ABCD"],
    ["  ", ""],
    ["2026 Roadmap", "2R"],
  ])("%s → %s", (name, key) => {
    expect(suggestKey(name)).toBe(key);
  });
});
