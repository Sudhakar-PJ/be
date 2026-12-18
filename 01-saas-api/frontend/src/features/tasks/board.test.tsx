import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TASK_STATUSES, type Project, type Task, type WorkspaceRole } from "@/lib/api/responses";
import type { TaskStatus } from "@/lib/api/types";
import { STATUS_LABEL } from "@/lib/task-labels";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { memberRow, project as makeProject } from "@/test/fixtures/project";
import { task } from "@/test/fixtures/task";
import { userProfile } from "@/test/fixtures/user";
import { workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

const ME = userProfile().id;
const WS = workspaceRow();
const W = WS.id;

interface Backend {
  project: Project;
  tasks: Map<string, Task>;
  lists: URLSearchParams[];
  patches: { ifMatch: string | null; body: Record<string, unknown> }[];
  /** Answers a PATCH instead of the in-memory API when it returns a response. */
  patch?: ((body: Record<string, unknown>) => Response | undefined) | undefined;
}

/** Signed in with `role`, against an in-memory tasks API that checks If-Match. */
function backend(
  role: WorkspaceRole,
  tasks: Task[],
  project: Project = makeProject({ key: "API" }),
): Backend {
  const state: Backend = {
    project,
    tasks: new Map(tasks.map((t) => [t.id, t])),
    lists: [],
    patches: [],
  };
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    http.get("*/api/v1/tenants", () =>
      HttpResponse.json({ status: "success", data: { tenants: [{ ...WS, role }] } }),
    ),
    http.get("*/api/v1/tenants/:id/members", () =>
      HttpResponse.json({
        status: "success",
        data: { members: [memberRow(ME, "Priya Raman", role)] },
      }),
    ),
    http.get("*/api/v1/projects/:id", () =>
      HttpResponse.json({ status: "success", data: { project: state.project } }),
    ),
    http.get("*/api/v1/custom-fields", () =>
      HttpResponse.json({ status: "success", data: { customFields: [] } }),
    ),
    http.get("*/api/v1/tasks", ({ request }) => {
      const q = new URL(request.url).searchParams;
      state.lists.push(q);
      const items = [...state.tasks.values()].filter(
        (t) =>
          t.status === q.get("status") &&
          (!q.get("assignee") || t.assigneeId === (q.get("assignee") === "me" ? ME : null)),
      );
      return HttpResponse.json({
        status: "success",
        data: { items, pageInfo: { hasNextPage: false, endCursor: null } },
      });
    }),
    http.get("*/api/v1/tasks/:id", ({ params }) => {
      const t = state.tasks.get(params.id as string);
      return t
        ? HttpResponse.json({ status: "success", data: { task: t } })
        : problem(404, "TASK_NOT_FOUND");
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
  );
  return state;
}

const boardPath = (state: Backend, query = "") =>
  `/w/${W}/projects/${state.project.id}/board${query ? `?${query}` : ""}`;

/** A column of the board, found by its status label. */
async function column(label: string) {
  const heading = await screen.findByRole("heading", { name: new RegExp(`^${label}`) });
  const section = heading.closest("section");
  if (!section) throw new Error(`no column ${label}`);
  return within(section);
}

/*
 * jsdom lays nothing out, and dnd-kit finds the column under a card by its rectangle. Columns
 * stand side by side, 300px apart; cards stack inside them. The copy that follows the pointer
 * (keyboard here) starts where the lifted card was.
 */
let lifted: DOMRect | null = null;
function fakeLayout() {
  const rectOf = (el: Element): DOMRect => {
    const col = el.closest<HTMLElement>("[data-status]");
    if (el.closest("[data-drag-card]") || el.querySelector("[data-drag-card]")) {
      return lifted ?? new DOMRect(0, 0, 272, 60);
    }
    if (!col) return new DOMRect(0, 0, 0, 0);
    const left = TASK_STATUSES.indexOf(col.dataset.status as TaskStatus) * 300;
    const li = el.closest("li");
    if (!li) return new DOMRect(left, 0, 288, 800);
    const index = [...(li.parentElement?.children ?? [])].indexOf(li);
    return new DOMRect(left + 8, 40 + index * 70, 272, 60);
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return rectOf(this);
  });
  return rectOf;
}

/** Picks the card up with Space, moves it `steps` columns (negative: left), drops it. */
async function keyboardMove(title: string, steps: number, rectOf: (el: Element) => DOMRect) {
  const link = await screen.findByRole("link", { name: title });
  const card = link.closest("li");
  if (!card) throw new Error("no card");
  lifted = rectOf(card);
  link.focus();
  fireEvent.keyDown(link, { code: "Space", key: " " });
  // dnd-kit listens on the window from the next frame.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  for (let i = 0; i < Math.abs(steps); i += 1) {
    fireEvent.keyDown(document.activeElement ?? document.body, {
      code: steps > 0 ? "ArrowRight" : "ArrowLeft",
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }
  fireEvent.keyDown(document.activeElement ?? document.body, { code: "Space", key: " " });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
}

describe("task board", () => {
  let rectOf: (el: Element) => DOMRect;
  beforeEach(() => {
    rectOf = fakeLayout();
    lifted = null;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a column per status, each its own list with the board's filters", async () => {
    const state = backend("MEMBER", [
      task({ title: "Mine, to do", status: "TODO", assigneeId: ME }),
      task({ title: "Mine, in review", status: "IN_REVIEW", assigneeId: ME }),
      task({ title: "Someone else's", status: "TODO", assigneeId: null }),
    ]);
    renderApp(boardPath(state, "assignee=me&status=DONE"));

    const todo = await column("To do");
    expect(await todo.findByRole("link", { name: "Mine, to do" })).toBeVisible();
    expect(todo.getByText("1")).toBeVisible();
    expect(
      (await column("In review")).getByRole("link", { name: "Mine, in review" }),
    ).toBeVisible();
    expect(screen.queryByText("Someone else's")).not.toBeInTheDocument();
    for (const status of TASK_STATUSES) expect(await column(STATUS_LABEL[status])).toBeTruthy();

    // One request per column, each with the filter; a status in the URL is ignored.
    await waitFor(() => {
      expect(new Set(state.lists.map((q) => q.get("status")))).toEqual(new Set(TASK_STATUSES));
    });
    expect(state.lists.every((q) => q.get("assignee") === "me")).toBe(true);
    expect(screen.queryByRole("combobox", { name: "Status" })).not.toBeInTheDocument();
    // Switching to the list keeps the filters.
    expect(screen.getByRole("link", { name: "List" })).toHaveAttribute(
      "href",
      expect.stringContaining("assignee=me"),
    );
  });

  it("moves a card with the keyboard and saves only the status, with If-Match", async () => {
    const moving = task({ title: "Ship the board", status: "TODO", version: 3 });
    const state = backend("MEMBER", [moving]);
    renderApp(boardPath(state));
    await (await column("To do")).findByRole("link", { name: "Ship the board" });
    const listsBefore = state.lists.length;

    await keyboardMove("Ship the board", 1, rectOf);

    await waitFor(() => {
      expect(state.patches).toEqual([{ ifMatch: '"v3"', body: { status: "IN_PROGRESS" } }]);
    });
    const moved = await (
      await column("In progress")
    ).findByRole("link", {
      name: "Ship the board",
    });
    expect(moved).toBeVisible();
    // Focus follows the card to its new column, ready for the next move.
    await waitFor(() => {
      expect(moved).toHaveFocus();
    });
    expect((await column("To do")).queryByText("Ship the board")).not.toBeInTheDocument();
    // The saved task replaces the moved card; the columns aren't fetched again.
    expect(state.lists.length).toBe(listsBefore);
  });

  it("Escape puts the card down where it was, without saving", async () => {
    const state = backend("MEMBER", [task({ title: "Stay put", status: "TODO" })]);
    renderApp(boardPath(state));
    const link = await (await column("To do")).findByRole("link", { name: "Stay put" });
    lifted = rectOf(link.closest("li") as Element);
    link.focus();
    fireEvent.keyDown(link, { code: "Space", key: " " });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    fireEvent.keyDown(document.activeElement ?? document.body, { code: "ArrowRight" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    fireEvent.keyDown(document.activeElement ?? document.body, { code: "Escape" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect((await column("To do")).getByRole("link", { name: "Stay put" })).toBeVisible();
    expect(state.patches).toEqual([]);
  });

  it("puts the card back and says why when the save fails", async () => {
    const state = backend("MEMBER", [task({ title: "Has open subtasks", status: "IN_REVIEW" })]);
    state.patch = () => problem(409, "OPEN_SUBTASKS_EXIST", { title: "Open subtasks" });
    renderApp(boardPath(state));
    await (await column("In review")).findByRole("link", { name: "Has open subtasks" });

    await keyboardMove("Has open subtasks", 1, rectOf);

    expect(await screen.findByText(/stayed in In review/)).toBeVisible();
    expect(screen.getByText(/Its subtasks aren't all done/)).toBeVisible();
    const back = (await column("In review")).getByRole("link", { name: "Has open subtasks" });
    expect(back).toBeVisible();
    expect(back).toHaveFocus();
    expect((await column("Done")).queryByText("Has open subtasks")).not.toBeInTheDocument();
  });

  it("still moves a card someone else edited, if they left its status alone", async () => {
    const t = task({ title: "Edited elsewhere", status: "TODO", version: 1 });
    const state = backend("MEMBER", [t]);
    renderApp(boardPath(state));
    await (await column("To do")).findByRole("link", { name: "Edited elsewhere" });
    // Another tab saves a new title: version 2, still To do.
    state.tasks.set(t.id, { ...t, title: "Edited elsewhere", priority: "HIGH", version: 2 });

    await keyboardMove("Edited elsewhere", 1, rectOf);

    await waitFor(() => {
      expect(state.patches.map((p) => p.ifMatch)).toEqual(['"v1"', '"v2"']);
    });
    expect(
      await (await column("In progress")).findByRole("link", { name: "Edited elsewhere" }),
    ).toBeVisible();
    expect(state.tasks.get(t.id)).toMatchObject({ status: "IN_PROGRESS", priority: "HIGH" });
  });

  it("shows where a card really is when someone else moved it first", async () => {
    const t = task({ title: "Raced", status: "TODO", version: 1 });
    const state = backend("MEMBER", [t]);
    renderApp(boardPath(state));
    await (await column("To do")).findByRole("link", { name: "Raced" });
    state.tasks.set(t.id, { ...t, status: "DONE", version: 2 });

    await keyboardMove("Raced", 1, rectOf);

    expect(await screen.findByText(/was moved by someone else/)).toBeVisible();
    expect(screen.getByText("It's in Done now.")).toBeVisible();
    expect(await (await column("Done")).findByRole("link", { name: "Raced" })).toBeVisible();
    expect((await column("In progress")).queryByText("Raced")).not.toBeInTheDocument();
    // Nothing overwritten: only the first, refused save was sent.
    expect(state.patches).toHaveLength(1);
  });

  it("lets viewers open cards but not move them", async () => {
    const state = backend("VIEWER", [task({ title: "Look only", status: "TODO" })]);
    renderApp(boardPath(state));
    const link = await (await column("To do")).findByRole("link", { name: "Look only" });
    expect(link).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("button", { name: "New task" })).not.toBeInTheDocument();

    await keyboardMove("Look only", 1, rectOf);
    expect(state.patches).toEqual([]);
    expect((await column("To do")).getByRole("link", { name: "Look only" })).toBeVisible();
  });
});
