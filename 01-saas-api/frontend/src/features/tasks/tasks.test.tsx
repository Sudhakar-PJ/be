import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CustomField, Project, Task, WorkspaceRole } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { memberRow, project as makeProject } from "@/test/fixtures/project";
import { customField, task } from "@/test/fixtures/task";
import { userProfile } from "@/test/fixtures/user";
import { workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import { parseTaskSearch, toListQuery } from "./search";

const ME = userProfile().id;
const DANA = "0190c7e0-0000-7000-8000-0000000000d1";
const WS = workspaceRow();
const W = WS.id;

interface Backend {
  project: Project;
  tasks: Task[];
  fields: CustomField[];
  /** The query string of every task list request. */
  lists: URLSearchParams[];
  creates: { body: Record<string, unknown>; key: string | null }[];
  list?: (() => Response | undefined) | undefined;
  create?: (body: Record<string, unknown>) => Response | undefined;
}

function matches(t: Task, q: URLSearchParams): boolean {
  const assignee = q.get("assignee");
  const custom = q.get("customField");
  const search = q.get("search")?.toLowerCase();
  return (
    (!q.get("status") || t.status === q.get("status")) &&
    (!q.get("priority") || t.priority === q.get("priority")) &&
    (!q.get("issueType") || t.issueType === q.get("issueType")) &&
    (!assignee ||
      (assignee === "unassigned"
        ? t.assigneeId === null
        : t.assigneeId === (assignee === "me" ? ME : assignee))) &&
    (!search || t.title.toLowerCase().includes(search)) &&
    (!custom ||
      Object.entries(JSON.parse(custom) as Record<string, unknown>).every(
        ([k, v]) => JSON.stringify(t.customFieldValues[k]) === JSON.stringify(v),
      ))
  );
}

/** Signed in with `role`, looking at one project, against an in-memory tasks API. */
function backend(
  role: WorkspaceRole = "MEMBER",
  { tasks = [], fields = [], project = makeProject({ key: "API" }) }: Partial<Backend> = {},
): Backend {
  const state: Backend = { project, tasks, fields, lists: [], creates: [] };
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    http.get("*/api/v1/tenants", () =>
      HttpResponse.json({ status: "success", data: { tenants: [{ ...WS, role }] } }),
    ),
    http.get("*/api/v1/tenants/:id/members", () =>
      HttpResponse.json({
        status: "success",
        data: {
          members: [
            memberRow(ME, "Priya Raman", role),
            memberRow(DANA, "Dana Whitfield", "MEMBER"),
          ],
        },
      }),
    ),
    http.get("*/api/v1/projects/:id", () =>
      HttpResponse.json({ status: "success", data: { project: state.project } }),
    ),
    http.get("*/api/v1/projects/:id/members", () =>
      HttpResponse.json({ status: "success", data: { members: [] } }),
    ),
    http.get("*/api/v1/custom-fields", ({ request }) => {
      expect(new URL(request.url).searchParams.get("projectId")).toBe(state.project.id);
      return HttpResponse.json({ status: "success", data: { customFields: state.fields } });
    }),
    http.get("*/api/v1/tasks", ({ request }) => {
      expect(request.headers.get("X-Tenant-ID")).toBe(W);
      const q = new URL(request.url).searchParams;
      state.lists.push(q);
      const override = state.list?.();
      if (override) return override;
      const all = state.tasks.filter((t) => matches(t, q));
      const limit = Number(q.get("limit"));
      const start = Number(q.get("cursor") ?? "0");
      const more = start + limit < all.length;
      return HttpResponse.json({
        status: "success",
        data: {
          items: all.slice(start, start + limit),
          pageInfo: { hasNextPage: more, endCursor: more ? String(start + limit) : null },
        },
      });
    }),
    http.post("*/api/v1/tasks", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      state.creates.push({ body, key: request.headers.get("Idempotency-Key") });
      const override = state.create?.(body);
      if (override) return override;
      const created = task({
        title: body.title as string,
        number: state.tasks.length + 1,
        status: body.status as Task["status"],
      });
      state.tasks = [created, ...state.tasks];
      return HttpResponse.json({ status: "success", data: { task: created } }, { status: 201 });
    }),
  );
  return state;
}

const tasksPath = (state: Backend, query = "") =>
  `/w/${W}/projects/${state.project.id}${query ? `?${query}` : ""}`;

/** The last list request's query, once the list has settled. */
function lastList(state: Backend): URLSearchParams {
  const q = state.lists.at(-1);
  if (!q) throw new Error("No task list request yet");
  return q;
}

async function pick(user: ReturnType<typeof userEvent.setup>, filter: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: filter }));
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("task list", () => {
  // jsdom answers media queries for a 1024px window, where the date columns give way: these
  // tests look at a wide desktop, where no max-width query matches.
  beforeEach(() => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: false,
          media: query,
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList,
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows ID, title, status, priority, assignee, due date and estimate", async () => {
    const state = backend("MEMBER", {
      tasks: [
        task({
          number: 142,
          title: "Rotate JWT signing keys without logging users out",
          status: "IN_PROGRESS",
          priority: "URGENT",
          assigneeId: DANA,
          dueDate: "2026-03-15T23:59:59.000Z",
          estimatedHours: 6,
        }),
        task({ number: 7, issueType: "BUG", title: "Webhook retries forever", status: "DONE" }),
      ],
    });
    renderApp(tasksPath(state));

    const row = (await screen.findByText("API-142")).closest("tr");
    if (!row) throw new Error("no row");
    const cells = within(row);
    expect(cells.getByText("Rotate JWT signing keys without logging users out")).toBeVisible();
    expect(cells.getByText("In progress")).toBeVisible();
    expect(cells.getByText("Urgent")).toBeVisible();
    expect(await cells.findByText("Dana Whitfield")).toBeVisible();
    expect(cells.getByText("6h")).toBeVisible();
    // Past and not done: marked overdue for screen readers, not by colour alone.
    expect(cells.getByText(/\(overdue\)/)).toBeInTheDocument();

    const bug = (await screen.findByText("API-7")).closest("tr");
    if (!bug) throw new Error("no row");
    expect(within(bug).getByText("Bug")).toBeVisible();
    expect(within(bug).getByText("Unassigned")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("2 tasks");
    expect(lastList(state).get("projectId")).toBe(state.project.id);
  });

  it("reads its filters from the URL, so a reload or a shared link shows the same list", async () => {
    const state = backend("MEMBER", {
      tasks: [
        task({ title: "Mine, in progress", status: "IN_PROGRESS", assigneeId: ME }),
        task({ title: "Dana's, in progress", status: "IN_PROGRESS", assigneeId: DANA }),
        task({ title: "Mine, to do", status: "TODO", assigneeId: ME }),
      ],
    });
    renderApp(tasksPath(state, "status=IN_PROGRESS&assignee=me&q=mine"));

    expect(await screen.findByText("Mine, in progress")).toBeVisible();
    expect(screen.queryByText("Dana's, in progress")).not.toBeInTheDocument();
    expect(screen.queryByText("Mine, to do")).not.toBeInTheDocument();
    const q = lastList(state);
    expect(q.get("status")).toBe("IN_PROGRESS");
    expect(q.get("assignee")).toBe("me");
    expect(q.get("search")).toBe("mine");
    expect(screen.getByRole("searchbox", { name: "Search tasks" })).toHaveValue("mine");
    expect(
      screen.getByRole("button", { name: "Remove filter: Status: In progress" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Remove filter: Assignee: Me" })).toBeVisible();
  });

  it("drops filters it doesn't recognise instead of failing", async () => {
    const state = backend("MEMBER", { tasks: [task({ title: "Still listed" })] });
    renderApp(tasksPath(state, "status=SHIPPED&assignee=%3Cscript%3E&priority=urgent"));

    expect(await screen.findByText("Still listed")).toBeVisible();
    const q = lastList(state);
    expect(q.has("status")).toBe(false);
    expect(q.has("assignee")).toBe(false);
    expect(q.has("priority")).toBe(false);
  });

  it("puts a chosen filter in the URL; removing its chip takes it out again", async () => {
    const state = backend("MEMBER", {
      tasks: [
        task({ title: "Urgent one", priority: "URGENT" }),
        task({ title: "Low one", priority: "LOW" }),
      ],
    });
    const user = userEvent.setup();
    const app = renderApp(tasksPath(state));
    await screen.findByText("Low one");

    await pick(user, "Priority", "Urgent");
    await waitFor(() => {
      expect(screen.queryByText("Low one")).not.toBeInTheDocument();
    });
    expect(app.location().search).toEqual({ priority: "URGENT" });
    expect(lastList(state).get("priority")).toBe("URGENT");

    await user.click(screen.getByRole("button", { name: "Remove filter: Priority: Urgent" }));
    expect(await screen.findByText("Low one")).toBeVisible();
    expect(app.location().search).toEqual({});
  });

  it("searches once typing pauses, not on every keystroke", async () => {
    const state = backend("MEMBER", {
      tasks: [task({ title: "Rotate JWT keys" }), task({ title: "Fix webhook retries" })],
    });
    const user = userEvent.setup();
    const app = renderApp(tasksPath(state));
    await screen.findByText("Fix webhook retries");
    const before = state.lists.length;

    await user.type(screen.getByRole("searchbox", { name: "Search tasks" }), "jwt");
    await waitFor(() => {
      expect(screen.queryByText("Fix webhook retries")).not.toBeInTheDocument();
    });
    const searches = state.lists.slice(before).map((q) => q.get("search"));
    expect(searches).toEqual(["jwt"]);
    expect(app.location().search).toEqual({ q: "jwt" });
  });

  it("filters on a custom field: a multi-select field matches tasks that include the option", async () => {
    const env = customField({
      name: "Environments",
      fieldKey: "envs",
      fieldType: "MULTI_SELECT",
      options: ["staging", "production"],
    });
    const tier = customField({ name: "Tier", fieldKey: "tier", options: ["gold", "free"] });
    const state = backend("MEMBER", {
      fields: [
        env,
        tier,
        customField({ name: "Notes", fieldKey: "notes", fieldType: "TEXT", options: null }),
      ],
      tasks: [
        task({ title: "Prod gold", customFieldValues: { envs: ["production"], tier: "gold" } }),
        task({ title: "Staging gold", customFieldValues: { envs: ["staging"], tier: "gold" } }),
      ],
    });
    const user = userEvent.setup();
    renderApp(tasksPath(state, `cf=${encodeURIComponent(JSON.stringify({ tier: "gold" }))}`));
    expect(await screen.findByText("Staging gold")).toBeVisible();
    expect(JSON.parse(lastList(state).get("customField") ?? "")).toEqual({ tier: "gold" });
    // Text fields aren't offered as filters: only fields with a fixed list of options.
    expect(screen.queryByRole("combobox", { name: "Notes" })).not.toBeInTheDocument();

    await pick(user, "Environments", "production");
    await waitFor(() => {
      expect(screen.queryByText("Staging gold")).not.toBeInTheDocument();
    });
    expect(JSON.parse(lastList(state).get("customField") ?? "")).toEqual({
      tier: "gold",
      envs: ["production"],
    });
  });

  it("says when filters match nothing, and clears them", async () => {
    const state = backend("MEMBER", { tasks: [task({ title: "Only one", status: "TODO" })] });
    const user = userEvent.setup();
    const app = renderApp(tasksPath(state, "status=DONE"));

    expect(await screen.findByText("No tasks match these filters")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("Only one")).toBeVisible();
    expect(app.location().search).toEqual({});
  });

  it("an empty project offers New task to members, and only says so to viewers", async () => {
    const state = backend("MEMBER");
    const view = renderApp(tasksPath(state));
    expect(await screen.findByText("No tasks yet")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "New task" }).length).toBeGreaterThan(0);
    view.view.unmount();

    const viewer = backend("VIEWER");
    renderApp(tasksPath(viewer));
    expect(await screen.findByText("No tasks yet")).toBeVisible();
    expect(screen.getByText("Nothing has been added to this project yet.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "New task" })).not.toBeInTheDocument();
  });

  it("offers no New task in an archived project", async () => {
    const state = backend("ADMIN", { project: makeProject({ key: "OLD", status: "ARCHIVED" }) });
    renderApp(tasksPath(state));
    expect(await screen.findByText(/This project is archived/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "New task" })).not.toBeInTheDocument();
  });

  it("shows the error with a retry when the list can't load", async () => {
    const state = backend("MEMBER", { tasks: [task({ title: "Back again" })] });
    state.list = () => problem(500, "INTERNAL_SERVER_ERROR");
    const user = userEvent.setup();
    renderApp(tasksPath(state));

    const retry = await screen.findByRole("button", { name: /try again/i }, { timeout: 15_000 });
    state.list = undefined;
    await user.click(retry);
    expect(await screen.findByText("Back again")).toBeVisible();
  }, 20_000);

  it("renders only the rows on screen, and fetches the next page near the end", async () => {
    const many = Array.from({ length: 250 }, (_, i) => task({ title: `Bulk ${String(i)}` }));
    const state = backend("MEMBER", { tasks: many });
    renderApp(tasksPath(state));
    await screen.findByText("Bulk 0");

    const rendered = () => screen.getAllByRole("row").length - 1; // minus the header row
    expect(rendered()).toBeLessThan(60);
    expect(state.lists).toHaveLength(1);
    expect(lastList(state).get("limit")).toBe("100");

    // Scroll to row 80 of 100: inside the last 30 rows, so page two is requested.
    act(() => {
      Object.defineProperty(window, "scrollY", { value: 80 * 36, configurable: true });
      fireEvent.scroll(window);
    });
    await waitFor(() => {
      expect(state.lists).toHaveLength(2);
    });
    expect(lastList(state).get("cursor")).toBe("100");
    expect(await screen.findByText("200 tasks so far. Scroll for more.")).toBeInTheDocument();
    expect(rendered()).toBeLessThan(60);
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  });
});

describe("on a phone", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("leads each title with its ID, and folds the filters behind one button", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query.includes("max-width"),
          media: query,
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList,
    );
    const state = backend("MEMBER", { tasks: [task({ number: 9, title: "Small screen" })] });
    const user = userEvent.setup();
    renderApp(tasksPath(state, "priority=HIGH&q=small"));

    await screen.findByText("No tasks match these filters");
    // Folded away: out of view and out of the accessibility tree.
    expect(screen.queryByRole("combobox", { name: "Priority" })).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Filters (1)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("combobox", { name: "Priority" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    const row = (await screen.findByText("Small screen")).closest("tr");
    if (!row) throw new Error("no row");
    expect(screen.queryByRole("columnheader", { name: "ID" })).not.toBeInTheDocument();
    expect(within(row).getByText("API-9")).toBeVisible();
    // The status label stays for screen readers when only the rail shows.
    expect(within(row).getByText("To do")).toHaveClass("sr-only");
  });
});

describe("new task", () => {
  async function openCreate(fields: CustomField[] = []) {
    const state = backend("MEMBER", { fields });
    const user = userEvent.setup();
    renderApp(tasksPath(state));
    await screen.findByText("No tasks yet");
    await user.click(screen.getAllByRole("button", { name: "New task" })[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    // The form loads on demand; once there, it takes focus.
    expect(await within(dialog).findByLabelText("Title")).toHaveFocus();
    return { state, user, dialog };
  }

  it("creates the task with an Idempotency-Key, once, even when double-clicked", async () => {
    const { state, user, dialog } = await openCreate();
    await user.type(within(dialog).getByLabelText("Title"), "Rotate JWT signing keys");
    await user.click(within(dialog).getByRole("combobox", { name: "Priority" }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    await user.click(within(dialog).getByRole("combobox", { name: "Assignee" }));
    await user.click(await screen.findByRole("option", { name: "Dana Whitfield" }));
    await user.type(within(dialog).getByLabelText(/Estimate/), "2.5");
    await user.dblClick(within(dialog).getByRole("button", { name: "Create task" }));

    expect(await screen.findByText("API-1 created")).toBeInTheDocument();
    expect(state.creates).toHaveLength(1);
    const sent = state.creates[0];
    expect(sent?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent?.body).toEqual({
      projectId: state.project.id,
      title: "Rotate JWT signing keys",
      issueType: "TASK",
      status: "TODO",
      priority: "HIGH",
      assigneeId: DANA,
      estimatedHours: 2.5,
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(await screen.findByText("Rotate JWT signing keys")).toBeVisible();
  });

  it("sends a due date as the end of that day in the user's time zone", async () => {
    const { state, user, dialog } = await openCreate();
    await user.type(within(dialog).getByLabelText("Title"), "Ship it");
    fireEvent.change(within(dialog).getByLabelText(/Due/), { target: { value: "2026-12-24" } });
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));

    await screen.findByText("API-1 created");
    expect(state.creates[0]?.body.dueDate).toBe(new Date("2026-12-24T23:59:59").toISOString());
  });

  it("asks for a title, and for required custom fields, before sending", async () => {
    const env = customField({ name: "Environment", fieldKey: "env", isRequired: true });
    const { state, user, dialog } = await openCreate([env]);
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));
    expect(await within(dialog).findByText("Give the task a title")).toBeVisible();

    await user.type(within(dialog).getByLabelText("Title"), "Deploy");
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));
    expect(await within(dialog).findByText("Environment is required")).toBeVisible();
    expect(state.creates).toHaveLength(0);

    await user.click(within(dialog).getByRole("combobox", { name: "Environment" }));
    await user.click(await screen.findByRole("option", { name: "production" }));
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));
    await screen.findByText("API-1 created");
    expect(state.creates[0]?.body.customFieldValues).toEqual({ env: "production" });
  });

  it("sends multi-select and number custom fields in the shapes the API takes", async () => {
    const { state, user, dialog } = await openCreate([
      customField({
        name: "Regions",
        fieldKey: "regions",
        fieldType: "MULTI_SELECT",
        options: ["eu", "us"],
      }),
      customField({ name: "Points", fieldKey: "points", fieldType: "NUMBER", options: null }),
    ]);
    await user.type(within(dialog).getByLabelText("Title"), "Fan out");
    await user.click(within(dialog).getByRole("checkbox", { name: "eu" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "us" }));
    await user.type(within(dialog).getByLabelText(/Points/), "5");
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));

    await screen.findByText("API-1 created");
    expect(state.creates[0]?.body.customFieldValues).toEqual({ regions: ["eu", "us"], points: 5 });
  });

  it("says so when the project was archived while the form was open", async () => {
    const { state, user, dialog } = await openCreate();
    state.create = () => problem(409, "PROJECT_ARCHIVED");

    await user.type(within(dialog).getByLabelText("Title"), "Late idea");
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));
    expect(await within(dialog).findByText(/archived while the form was open/)).toBeVisible();
  });

  it("puts INVALID_ASSIGNEE on the assignee field", async () => {
    const { state, user, dialog } = await openCreate();
    state.create = () => problem(400, "INVALID_ASSIGNEE");
    await user.type(within(dialog).getByLabelText("Title"), "Hand over");
    await user.click(within(dialog).getByRole("button", { name: "Create task" }));
    expect(
      await within(dialog).findByText(
        "This person isn't in the workspace any more. Choose someone else.",
      ),
    ).toBeVisible();
  });
});

describe("parseTaskSearch and toListQuery", () => {
  it("keeps valid values and drops the rest", () => {
    expect(
      parseTaskSearch({
        q: "  jwt  ",
        status: "DONE",
        priority: "nope",
        type: "BUG",
        assignee: "0190c7e0-0000-7000-8000-0000000000d1",
        cf: { tier: "gold", "Bad Key": "x", empty: "", n: 5 },
        extra: "ignored",
      }),
    ).toEqual({
      q: "jwt",
      status: "DONE",
      type: "BUG",
      assignee: "0190c7e0-0000-7000-8000-0000000000d1",
      cf: { tier: "gold" },
    });
    expect(parseTaskSearch({ cf: ["tier"], assignee: "anyone" })).toEqual({});
    expect(parseTaskSearch({ q: "x".repeat(500) }).q).toHaveLength(200);
  });

  it("sends a multi-select filter as an array, a dropdown filter as a value", () => {
    expect(
      toListQuery({ type: "EPIC", cf: { envs: "prod", tier: "gold" } }, new Set(["envs"])),
    ).toEqual({ issueType: "EPIC", customField: JSON.stringify({ envs: ["prod"], tier: "gold" }) });
  });
});
