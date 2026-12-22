import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CustomField, Task, TaskRelation, WorkspaceRole } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { memberRow, project as makeProject } from "@/test/fixtures/project";
import { customField, task as makeTask } from "@/test/fixtures/task";
import { userProfile } from "@/test/fixtures/user";
import { workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

const ME = userProfile().id;
const DANA = "0190c7e0-0000-7000-8000-0000000000d1";
// A real UUID: email links are checked for one.
const WS = workspaceRow({ id: "0190c7e0-0000-7000-8000-0000000000f1" });
const W = WS.id;
const PROJECT = makeProject({ key: "API" });

interface Patch {
  ifMatch: string | null;
  body: Record<string, unknown>;
}

interface Backend {
  tasks: Map<string, Task>;
  fields: CustomField[];
  relations: TaskRelation[];
  patches: Patch[];
  restored: string[];
  /** IDs of single tasks fetched (GET /tasks/:id). */
  reads: string[];
  /** Tasks in other projects that relations can point at. */
  elsewhere: Map<string, Task & { projectKey: string }>;
  patch?: (body: Record<string, unknown>) => Response | undefined;
  relate?: () => Response | undefined;
}

const task = (overrides: Partial<Task> = {}) => makeTask({ projectId: PROJECT.id, ...overrides });

/** Signed in with `role`, against an in-memory task API holding `tasks`. */
function backend(
  role: WorkspaceRole,
  tasks: Task[],
  { fields = [] }: { fields?: CustomField[] } = {},
): Backend {
  const state: Backend = {
    tasks: new Map(tasks.map((t) => [t.id, t])),
    fields,
    relations: [],
    patches: [],
    restored: [],
    reads: [],
    elsewhere: new Map(),
  };
  const children = (id: string) => [...state.tasks.values()].filter((t) => t.parentTaskId === id);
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
      HttpResponse.json({ status: "success", data: { project: PROJECT } }),
    ),
    http.get("*/api/v1/projects/:id/members", () =>
      HttpResponse.json({ status: "success", data: { members: [] } }),
    ),
    http.get("*/api/v1/custom-fields", () =>
      HttpResponse.json({ status: "success", data: { customFields: state.fields } }),
    ),
    http.get("*/api/v1/tasks", ({ request }) => {
      const search = new URL(request.url).searchParams.get("search")?.toLowerCase();
      const items = [...state.tasks.values()]
        .filter((t) => !search || t.title.toLowerCase().includes(search))
        .reverse();
      return HttpResponse.json({
        status: "success",
        data: { items, pageInfo: { hasNextPage: false, endCursor: null } },
      });
    }),
    http.get("*/api/v1/tasks/:id", ({ params }) => {
      state.reads.push(params.id as string);
      const t = state.tasks.get(params.id as string);
      if (!t) return problem(404, "TASK_NOT_FOUND");
      return HttpResponse.json({ status: "success", data: { task: t } });
    }),
    http.patch("*/api/v1/tasks/:id", async ({ params, request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      const ifMatch = request.headers.get("If-Match");
      state.patches.push({ ifMatch, body });
      const override = state.patch?.(body);
      if (override) return override;
      const current = state.tasks.get(params.id as string);
      if (!current) return problem(404, "TASK_NOT_FOUND");
      if (ifMatch !== `"v${String(current.version)}"`) return problem(412, "PRECONDITION_FAILED");
      const saved: Task = { ...current, ...(body as Partial<Task>), version: current.version + 1 };
      state.tasks.set(saved.id, saved);
      return HttpResponse.json({ status: "success", data: { task: saved } });
    }),
    http.delete("*/api/v1/tasks/:id", ({ params }) => {
      state.tasks.delete(params.id as string);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("*/api/v1/trash/:id/restore", ({ params }) => {
      state.restored.push(params.id as string);
      return HttpResponse.json({ status: "success", data: {} });
    }),
    http.post("*/api/v1/tasks", async ({ request }) => {
      const body = (await request.json()) as Partial<Task>;
      const created = task({ ...body, number: state.tasks.size + 1 });
      state.tasks.set(created.id, created);
      return HttpResponse.json({ status: "success", data: { task: created } }, { status: 201 });
    }),
    http.get("*/api/v1/tasks/:id/subtasks", ({ params }) => {
      const items = children(params.id as string);
      const done = items.filter((t) => t.status === "DONE").length;
      return HttpResponse.json({
        status: "success",
        data: {
          parentId: params.id,
          progress: {
            total: items.length,
            done,
            canceled: 0,
            percentComplete: items.length ? (done / items.length) * 100 : 0,
          },
          items,
        },
      });
    }),
    // Like the API: each relation brings the task at its other end.
    http.get("*/api/v1/tasks/:id/relations", ({ params }) =>
      HttpResponse.json({
        status: "success",
        data: {
          relations: state.relations
            .filter((r) => r.sourceTaskId === params.id || r.targetTaskId === params.id)
            .map((r) => {
              const otherId = r.sourceTaskId === params.id ? r.targetTaskId : r.sourceTaskId;
              const here = state.tasks.get(otherId);
              const there = state.elsewhere.get(otherId);
              const other = here ? { ...here, projectKey: PROJECT.key } : there;
              return other
                ? {
                    ...r,
                    otherTask: {
                      id: other.id,
                      number: other.number,
                      title: other.title,
                      status: other.status,
                      projectId: other.projectId,
                      projectKey: other.projectKey,
                    },
                  }
                : r;
            }),
        },
      }),
    ),
    http.post("*/api/v1/tasks/:id/relations", async ({ params, request }) => {
      const override = state.relate?.();
      if (override) return override;
      const body = (await request.json()) as Pick<TaskRelation, "targetTaskId" | "relationType">;
      const relation: TaskRelation = {
        id: crypto.randomUUID(),
        sourceTaskId: params.id as string,
        createdBy: ME,
        createdAt: "2026-12-01T10:00:00.000Z",
        ...body,
      };
      state.relations.push(relation);
      return HttpResponse.json({ status: "success", data: { relation } }, { status: 201 });
    }),
    http.get("*/api/v1/tasks/:id/activity", () =>
      HttpResponse.json({
        status: "success",
        data: {
          items: [
            {
              id: crypto.randomUUID(),
              actorId: DANA,
              action: "STATUS_CHANGED",
              fieldName: "status",
              oldValue: "TODO",
              newValue: "IN_PROGRESS",
              metadata: {},
              createdAt: "2026-12-02T10:00:00.000Z",
            },
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      }),
    ),
  );
  return state;
}

const listPath = (query = "") => `/w/${W}/projects/${PROJECT.id}${query ? `?${query}` : ""}`;
const pagePath = (id: string) => `/w/${W}/projects/${PROJECT.id}/tasks/${id}`;

async function pick(
  user: ReturnType<typeof userEvent.setup>,
  label: string | RegExp,
  option: string,
) {
  const form = await screen.findByRole("form", { name: "Task details" });
  await user.click(within(form).getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("task detail", () => {
  beforeEach(() => {
    // A wide window: every table column shows (jsdom answers for 1024px otherwise).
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

  it("opens from a title in the list into the side sheet, named in the URL; closing removes it", async () => {
    const t = task({ title: "Rotate JWT signing keys", number: 12 });
    backend("MEMBER", [t]);
    const user = userEvent.setup();
    const app = renderApp(listPath("status=TODO"));

    await user.click(await screen.findByRole("link", { name: "Rotate JWT signing keys" }));
    const sheet = await screen.findByRole("dialog", { name: /-12 Rotate JWT signing keys$/ });
    expect(await within(sheet).findByRole("textbox", { name: "Title" })).toHaveValue(
      "Rotate JWT signing keys",
    );
    // The sheet is named after the task: its ID and title.
    expect(
      within(sheet).getByRole("heading", { name: "API-12 Rotate JWT signing keys" }),
    ).toBeVisible();
    expect(app.location().search).toEqual({ status: "TODO", task: t.id });
    expect(await within(sheet).findByText(/moved it from To do to In progress/)).toBeVisible();

    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(app.location().search).toEqual({ status: "TODO" });
    });
  });

  it("asks before closing the sheet over unsaved edits, and keeps them on Keep editing", async () => {
    const t = task({ title: "Rotate keys", number: 12 });
    backend("MEMBER", [t]);
    const user = userEvent.setup();
    const app = renderApp(listPath(`task=${t.id}`));

    const sheet = await screen.findByRole("dialog", { name: /-12 Rotate keys$/ });
    const title = await within(sheet).findByRole("textbox", { name: "Title" });
    await user.clear(title);
    await user.type(title, "Rotate signing keys");

    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    await user.click(within(ask).getByRole("button", { name: "Keep editing" }));
    expect(app.location().search).toEqual({ task: t.id });
    expect(title).toHaveValue("Rotate signing keys");

    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Discard changes",
      }),
    );
    await waitFor(() => {
      expect(app.location().search).toEqual({});
    });
  });

  it("saves only what changed, against the version it loaded (If-Match)", async () => {
    const t = task({ title: "Rotate keys", version: 4 });
    const state = backend("MEMBER", [t]);
    const user = userEvent.setup();
    renderApp(pagePath(t.id));

    await pick(user, "Priority", "Urgent");
    const form = screen.getByRole("form", { name: "Task details" });
    await user.type(within(form).getByRole("textbox", { name: "Description" }), "Every 90 days");
    await user.click(within(form).getByRole("button", { name: "Save changes" }));

    expect(await within(form).findByText("Saved")).toBeVisible();
    expect(state.patches).toEqual([
      { ifMatch: '"v4"', body: { priority: "URGENT", description: "Every 90 days" } },
    ]);
    expect(within(form).queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.getByText(/v5/)).toBeVisible();
  });

  it("someone else saved first: shows both sides, never overwrites, saves the merge on top of theirs", async () => {
    const t = task({ title: "Rotate keys", priority: "MEDIUM", version: 1 });
    const state = backend("MEMBER", [t]);
    const user = userEvent.setup();
    renderApp(pagePath(t.id));
    await pick(user, "Priority", "Urgent");
    const form = screen.getByRole("form", { name: "Task details" });
    const title = within(form).getByRole("textbox", { name: "Title" });
    await user.clear(title);
    await user.type(title, "Rotate keys now");

    // Meanwhile, Dana saves a different priority and a status.
    state.tasks.set(t.id, { ...t, priority: "LOW", status: "IN_REVIEW", version: 2 });
    await user.click(within(form).getByRole("button", { name: "Save changes" }));

    const conflict = await screen.findByRole("region", {
      name: "Someone else saved this task first",
    });
    expect(state.tasks.get(t.id)).toMatchObject({ priority: "LOW", title: "Rotate keys" });
    const both = within(conflict).getByRole("group", { name: "Priority" });
    expect(within(both).getByRole("radio", { name: /Yours\s*Urgent/ })).toBeChecked();
    expect(within(conflict).getByText("Rotate keys now")).toBeVisible();
    expect(within(conflict).getByText("In review")).toBeVisible();

    await user.click(within(both).getByRole("radio", { name: /Theirs\s*Low/ }));
    await user.click(within(conflict).getByRole("button", { name: "Save with my changes" }));

    expect(await screen.findByText("Saved")).toBeVisible();
    expect(state.patches.at(-1)).toEqual({ ifMatch: '"v2"', body: { title: "Rotate keys now" } });
    expect(state.tasks.get(t.id)).toMatchObject({
      title: "Rotate keys now",
      priority: "LOW",
      status: "IN_REVIEW",
      version: 3,
    });
  });

  it("discarding in the conflict view shows their version", async () => {
    const t = task({ title: "Rotate keys", version: 1 });
    const state = backend("MEMBER", [t]);
    const user = userEvent.setup();
    renderApp(pagePath(t.id));
    await pick(user, "Priority", "Urgent");
    state.tasks.set(t.id, { ...t, title: "Rotate keys (theirs)", version: 2 });
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await user.click(await screen.findByRole("button", { name: "Discard my changes" }));
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Rotate keys (theirs)");
    expect(screen.getByRole("combobox", { name: "Priority" })).toHaveTextContent("Medium");
    expect(state.patches).toHaveLength(1);
  });

  it("puts hierarchy errors on their field", async () => {
    const t = task({ title: "Rotate keys" });
    const state = backend("MEMBER", [t]);
    state.patch = () => problem(409, "OPEN_SUBTASKS_EXIST");
    const user = userEvent.setup();
    renderApp(pagePath(t.id));
    await pick(user, "Status", "Done");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(
      await screen.findByText("Its subtasks aren't all done. Finish or cancel them first."),
    ).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("edits custom fields, sending only the changed one", async () => {
    const env = customField({ fieldKey: "env", options: ["staging", "production"] });
    const t = task({ customFieldValues: { env: "staging", legacy: 1 } });
    const state = backend("MEMBER", [t], { fields: [env] });
    const user = userEvent.setup();
    renderApp(pagePath(t.id));
    await pick(user, /^Environment/, "production");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("Saved");
    expect(state.patches[0]?.body).toEqual({
      customFieldValues: { env: "production" },
    });
  });

  it("adds a subtask and shows progress", async () => {
    const parent = task({ title: "Rotate keys" });
    const done = task({
      title: "Staging",
      issueType: "SUBTASK",
      parentTaskId: parent.id,
      status: "DONE",
    });
    backend("MEMBER", [parent, done]);
    const user = userEvent.setup();
    renderApp(pagePath(parent.id));

    const subtasks = await screen.findByRole("region", { name: "Subtasks" });
    expect(await within(subtasks).findByText("1 of 1 done")).toBeVisible();
    await user.type(
      within(subtasks).getByRole("textbox", { name: "New subtask title" }),
      "Production",
    );
    await user.click(within(subtasks).getByRole("button", { name: "Add" }));

    expect(await within(subtasks).findByRole("link", { name: "Production" })).toBeVisible();
    expect(await within(subtasks).findByText("1 of 2 done")).toBeVisible();
    expect(within(subtasks).getByRole("textbox", { name: "New subtask title" })).toHaveValue("");
  });

  it("links a task, and shows a blocking loop inline", async () => {
    const t = task({ title: "Rotate keys", number: 1 });
    const other = task({ title: "Webhook retries", number: 2 });
    const third = task({ title: "Export streams", number: 3 });
    const state = backend("MEMBER", [t, other, third]);
    const user = userEvent.setup();
    renderApp(pagePath(t.id));

    const links = await screen.findByRole("region", { name: "Linked tasks" });
    await user.click(within(links).getByRole("combobox", { name: "Link type" }));
    await user.click(await screen.findByRole("option", { name: "Blocks" }));
    await user.click(within(links).getByRole("button", { name: "Link a task" }));
    await user.type(screen.getByRole("textbox", { name: "Find a task to link" }), "webhook");
    await user.click(await screen.findByRole("button", { name: /Webhook retries/ }));

    const row = await within(links).findByRole("listitem");
    expect(row).toHaveTextContent("Blocks");
    expect(await within(row).findByText("Webhook retries")).toBeVisible();

    // The task itself, and tasks already linked, are never offered.
    await user.click(within(links).getByRole("button", { name: "Link a task" }));
    await user.type(screen.getByRole("textbox", { name: "Find a task to link" }), "re");
    const results = screen.getByRole("group", { name: "Results" });
    expect(await within(results).findByRole("button", { name: /Export streams/ })).toBeVisible();
    expect(within(results).queryByRole("button", { name: /Rotate keys/ })).toBeNull();
    expect(within(results).queryByRole("button", { name: /Webhook retries/ })).toBeNull();

    state.relate = () => problem(409, "CIRCULAR_DEPENDENCY_DETECTED");
    await user.click(screen.getByRole("button", { name: /Export streams/ }));
    expect(await within(links).findByRole("alert")).toHaveTextContent(
      "That would make a loop of blocking tasks",
    );
  });

  it("shows linked tasks from the relation list itself, without fetching each one", async () => {
    const t = task({ title: "Rotate keys", number: 1 });
    const blocker = task({ title: "Webhook retries", number: 2 });
    const OTHER_PROJECT = "0190c7e0-0000-7000-8000-0000000000f2";
    const away = {
      ...task({ title: "Billing export", number: 40, projectId: OTHER_PROJECT }),
      projectKey: "BIL",
    };
    const state = backend("MEMBER", [t, blocker]);
    state.elsewhere.set(away.id, away);
    state.relations.push(
      {
        id: crypto.randomUUID(),
        sourceTaskId: blocker.id,
        targetTaskId: t.id,
        relationType: "BLOCKS",
        createdBy: ME,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
      {
        id: crypto.randomUUID(),
        sourceTaskId: t.id,
        targetTaskId: away.id,
        relationType: "RELATES_TO",
        createdBy: ME,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    );
    renderApp(pagePath(t.id));

    const links = await screen.findByRole("region", { name: "Linked tasks" });
    const [first, second] = await within(links).findAllByRole("listitem");
    expect(first).toHaveTextContent("Blocked by");
    expect(first).toHaveTextContent("API-2");
    expect(
      within(first as HTMLElement).getByRole("link", { name: "Webhook retries" }),
    ).toBeVisible();
    // Another project's task: its own key, and it opens on its own page there.
    expect(second).toHaveTextContent("BIL-40");
    expect(
      within(second as HTMLElement).getByRole("link", { name: "Billing export" }),
    ).toHaveAttribute("href", `/w/${W}/projects/${OTHER_PROJECT}/tasks/${away.id}`);
    // Only the open task itself was fetched.
    expect(new Set(state.reads)).toEqual(new Set([t.id]));
  });

  it("is read-only for viewers", async () => {
    const t = task({ title: "Rotate keys" });
    backend("VIEWER", [t]);
    renderApp(pagePath(t.id));

    const title = await screen.findByRole("textbox", { name: "Title" });
    expect(title).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Status" })).toBeDisabled();
    expect(screen.queryByRole("textbox", { name: "New subtask title" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move to trash" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Link a task" })).toBeNull();
  });

  it("admins move it to the trash from the sheet, with Undo", async () => {
    const t = task({ title: "Rotate keys", number: 9 });
    const state = backend("ADMIN", [t]);
    const user = userEvent.setup();
    const app = renderApp(listPath(`task=${t.id}`));

    const sheet = await screen.findByRole("dialog", { name: /-9 Rotate keys$/ });
    await user.click(await within(sheet).findByRole("button", { name: "Move to trash" }));

    await waitFor(() => {
      expect(app.location().search).toEqual({});
    });
    expect(await screen.findByText("API-9 moved to the trash")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => {
      expect(state.restored).toEqual([t.id]);
    });
  });

  it("a task that's gone says so instead of an empty form", async () => {
    backend("MEMBER", []);
    renderApp(pagePath("0190c7e0-0000-7000-9000-999999999999"));
    expect(await screen.findByText("This task isn't available")).toBeVisible();
  });
});

describe("task links from email", () => {
  it("open the task in the workspace the link names", async () => {
    const t = task();
    backend("MEMBER", [t]);
    const app = renderApp(`/projects/${PROJECT.id}/tasks/${t.id}?workspace=${W}`);
    await waitFor(() => {
      expect(app.location().pathname).toBe(pagePath(t.id));
    });
    expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue(t.title);
  });

  it("without a workspace, go home with a message", async () => {
    const t = task();
    backend("MEMBER", [t]);
    const app = renderApp(`/projects/${PROJECT.id}/tasks/${t.id}`);
    expect(await screen.findByText("That task link isn't complete")).toBeVisible();
    expect(app.location().pathname).not.toContain("/tasks/");
  });
});
