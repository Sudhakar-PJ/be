import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

import { placementFor } from "./move-task";

const ME = userProfile().id;
const WS = workspaceRow();
const W = WS.id;

interface Backend {
  project: Project;
  tasks: Map<string, Task>;
  /** Board order, top first (each column takes its own tasks from it). */
  order: string[];
  /** Cards per column in one answer (the API's limit is 50). */
  pageSize: number;
  boards: URLSearchParams[];
  lists: URLSearchParams[];
  patches: { ifMatch: string | null; body: Record<string, unknown> }[];
  /** Answers a PATCH instead of the in-memory API when it returns a response. */
  patch?: ((body: Record<string, unknown>) => Response | undefined) | undefined;
}

type Placement = { above?: string | null; below?: string | null };

/** Signed in with `role`, against an in-memory tasks API that checks If-Match. */
function backend(
  role: WorkspaceRole,
  tasks: Task[],
  project: Project = makeProject({ key: "API" }),
): Backend {
  const state: Backend = {
    project,
    tasks: new Map(tasks.map((t) => [t.id, t])),
    order: tasks.map((t) => t.id),
    pageSize: 50,
    boards: [],
    lists: [],
    patches: [],
  };
  /** A column's cards in board order, with the board's filters. */
  const columnOf = (status: string, q: URLSearchParams) =>
    state.order
      .map((id) => state.tasks.get(id))
      .filter(
        (t): t is Task =>
          !!t &&
          t.status === status &&
          (!q.get("assignee") || t.assigneeId === (q.get("assignee") === "me" ? ME : null)),
      );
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
    http.get("*/api/v1/tasks/board", ({ request }) => {
      const q = new URL(request.url).searchParams;
      state.boards.push(q);
      return HttpResponse.json({
        status: "success",
        data: {
          columns: TASK_STATUSES.map((status) => {
            const all = columnOf(status, q);
            const more = all.length > state.pageSize;
            return {
              status,
              items: all.slice(0, state.pageSize),
              pageInfo: {
                hasNextPage: more,
                endCursor: more ? String(state.pageSize) : null,
                total: all.length,
              },
            };
          }),
        },
      });
    }),
    // A column's later pages.
    http.get("*/api/v1/tasks", ({ request }) => {
      const q = new URL(request.url).searchParams;
      state.lists.push(q);
      const all = columnOf(q.get("status") ?? "", q);
      const start = Number(q.get("cursor") ?? "0");
      const more = start + state.pageSize < all.length;
      return HttpResponse.json({
        status: "success",
        data: {
          items: all.slice(start, start + state.pageSize),
          pageInfo: { hasNextPage: more, endCursor: more ? String(start + state.pageSize) : null },
        },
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
      const { boardPlacement, ...changes } = body as Partial<Task> & {
        boardPlacement?: Placement;
      };
      const saved: Task = { ...current, ...changes, version: current.version + 1 };
      state.tasks.set(saved.id, saved);
      // Board order: after `above`, before `below`, or on top of the column.
      state.order = state.order.filter((id) => id !== saved.id);
      const first = state.order.findIndex((id) => state.tasks.get(id)?.status === saved.status);
      const at = boardPlacement?.above
        ? state.order.indexOf(boardPlacement.above) + 1
        : boardPlacement?.below
          ? state.order.indexOf(boardPlacement.below)
          : first === -1
            ? 0
            : first;
      state.order.splice(at, 0, saved.id);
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

/** The card titles of a column, top first. */
function titles(col: { queryAllByRole: (role: "link") => HTMLElement[] }): string[] {
  return col.queryAllByRole("link").map((link) => link.textContent);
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
  const code = steps > 0 ? "ArrowRight" : "ArrowLeft";
  await keyboardDrag(
    title,
    Array.from({ length: Math.abs(steps) }, () => code),
    rectOf,
  );
}

/** Picks the card up with Space, presses the arrow keys given, drops it with Space. */
async function keyboardDrag(title: string, codes: string[], rectOf: (el: Element) => DOMRect) {
  const link = await screen.findByRole("link", { name: title });
  const card = link.closest("li");
  if (!card) throw new Error("no card");
  lifted = rectOf(card);
  link.focus();
  fireEvent.keyDown(link, { code: "Space", key: " " });
  // dnd-kit listens on the window from the next frame.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  for (const code of codes) {
    fireEvent.keyDown(document.activeElement ?? document.body, { code });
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

  it("loads every column in one request, with the board's filters", async () => {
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

    // One request for the whole board, with the filter; a status in the URL is ignored.
    expect(state.boards).toHaveLength(1);
    expect(state.lists).toHaveLength(0);
    const q = state.boards[0];
    expect(q?.get("projectId")).toBe(state.project.id);
    expect(q?.get("assignee")).toBe("me");
    expect(q?.has("status")).toBe(false);
    expect(screen.queryByRole("combobox", { name: "Status" })).not.toBeInTheDocument();
    // Switching to the list keeps the filters.
    expect(screen.getByRole("link", { name: "List" })).toHaveAttribute(
      "href",
      expect.stringContaining("assignee=me"),
    );
  });

  it("moves a card with the keyboard and saves its status and place, with If-Match", async () => {
    const moving = task({ title: "Ship the board", status: "TODO", version: 3 });
    const state = backend("MEMBER", [moving]);
    renderApp(boardPath(state));
    await (await column("To do")).findByRole("link", { name: "Ship the board" });

    await keyboardMove("Ship the board", 1, rectOf);

    await waitFor(() => {
      expect(state.patches).toEqual([
        {
          ifMatch: '"v3"',
          body: { status: "IN_PROGRESS", boardPlacement: { above: null, below: null } },
        },
      ]);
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
    // The saved task replaces the moved card; the board isn't fetched again.
    expect(state.boards).toHaveLength(1);
    expect((await column("In progress")).getByText("1")).toBeVisible();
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
  it("lands a card moved to another column on top of it", async () => {
    const waiting = task({ title: "Waiting", status: "TODO" });
    const first = task({ title: "First in progress", status: "IN_PROGRESS" });
    const second = task({ title: "Second in progress", status: "IN_PROGRESS" });
    const state = backend("MEMBER", [waiting, first, second]);
    renderApp(boardPath(state));
    await (await column("To do")).findByRole("link", { name: "Waiting" });

    await keyboardMove("Waiting", 1, rectOf);

    await waitFor(() => {
      expect(state.patches[0]?.body).toEqual({
        status: "IN_PROGRESS",
        boardPlacement: { above: null, below: first.id },
      });
    });
    await waitFor(async () => {
      expect(titles(await column("In progress"))).toEqual([
        "Waiting",
        "First in progress",
        "Second in progress",
      ]);
    });
  });

  it("reorders a column with the up and down arrows, and keeps the order", async () => {
    const a = task({ title: "Alpha", status: "TODO" });
    const b = task({ title: "Bravo", status: "TODO" });
    const c = task({ title: "Charlie", status: "TODO", version: 4 });
    const state = backend("MEMBER", [a, b, c]);
    renderApp(boardPath(state));
    await (await column("To do")).findByRole("link", { name: "Charlie" });

    await keyboardDrag("Charlie", ["ArrowUp", "ArrowUp"], rectOf);

    // Only the place is saved: the status stays.
    await waitFor(() => {
      expect(state.patches).toEqual([
        { ifMatch: '"v4"', body: { boardPlacement: { above: null, below: a.id } } },
      ]);
    });
    expect(titles(await column("To do"))).toEqual(["Charlie", "Alpha", "Bravo"]);
    expect(
      screen.getByText("Moved API-" + String(c.number) + " to position 1 in To do."),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("link", { name: "Charlie" })).toHaveFocus();
    });
    expect(state.order.slice(0, 3)).toEqual([c.id, a.id, b.id]);
  });

  it("draws the dropped card in its new place at once, and shows the keys while moving", async () => {
    const state = backend("MEMBER", [
      task({ title: "Alpha", status: "TODO" }),
      task({ title: "Bravo", status: "TODO" }),
    ]);
    renderApp(boardPath(state));
    const link = await (await column("To do")).findByRole("link", { name: "Bravo" });
    // The keys for a focused card, on screen but hidden from screen readers (they get the
    // instructions instead).
    expect(screen.getByText("move", { ignore: "[aria-live], .sr-only" })).toBeInTheDocument();
    lifted = rectOf(link.closest("li") as Element);
    link.focus();
    fireEvent.keyDown(link, { code: "Space", key: " " });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.getByText("change column").closest("[aria-hidden]")).not.toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { code: "ArrowUp" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    fireEvent.keyDown(document.activeElement ?? document.body, { code: "Space", key: " " });
    // Same render as the drop, before the save or the cache: the drop animation measures the
    // card here, so it must already be in its new place (it used to fly back first).
    expect(titles(await column("To do"))).toEqual(["Bravo", "Alpha"]);
    expect(screen.queryByText("change column")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(state.patches).toHaveLength(1);
    });
    expect(titles(await column("To do"))).toEqual(["Bravo", "Alpha"]);
  });

  it("says where the card is as it moves within the column", async () => {
    const state = backend("MEMBER", [
      task({ title: "One", status: "TODO" }),
      task({ title: "Two", status: "TODO" }),
    ]);
    renderApp(boardPath(state));
    const link = await (await column("To do")).findByRole("link", { name: "One" });
    lifted = rectOf(link.closest("li") as Element);
    link.focus();
    fireEvent.keyDown(link, { code: "Space", key: " " });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    fireEvent.keyDown(document.activeElement ?? document.body, { code: "ArrowDown" });
    expect(await screen.findByText("Position 2 of 2 in To do.")).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { code: "Escape" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(state.patches).toEqual([]);
  });

  it("snaps back and reloads the board when the cards around the drop have moved", async () => {
    const a = task({ title: "Alpha", status: "TODO" });
    const b = task({ title: "Bravo", status: "TODO" });
    const state = backend("MEMBER", [a, b]);
    state.patch = () => problem(409, "BOARD_ORDER_CHANGED", { title: "Board order changed" });
    renderApp(boardPath(state));
    await (await column("To do")).findByRole("link", { name: "Bravo" });

    await keyboardDrag("Bravo", ["ArrowUp"], rectOf);

    expect(await screen.findByText(`API-${String(b.number)} wasn't moved`)).toBeVisible();
    expect(screen.getByText(/Someone else moved cards in that column/)).toBeVisible();
    await waitFor(() => {
      expect(state.boards).toHaveLength(2);
    });
    expect(titles(await column("To do"))).toEqual(["Alpha", "Bravo"]);
  });

  it("shows a column's total, and loads more of it on demand in board order", async () => {
    const tasks = Array.from({ length: 3 }, (_, i) =>
      task({ title: `Card ${String(i + 1)}`, status: "BACKLOG" }),
    );
    const state = backend("MEMBER", tasks);
    state.pageSize = 2;
    const user = userEvent.setup();
    renderApp(boardPath(state));
    const backlog = await column("Backlog");
    await backlog.findByRole("link", { name: "Card 2" });
    expect(backlog.getByText("3")).toBeVisible();
    expect(backlog.queryByRole("link", { name: "Card 3" })).not.toBeInTheDocument();

    await user.click(backlog.getByRole("button", { name: "Show more" }));

    expect(await backlog.findByRole("link", { name: "Card 3" })).toBeVisible();
    const q = state.lists[0];
    expect(q?.get("status")).toBe("BACKLOG");
    expect(q?.get("sort")).toBe("board");
    expect(q?.get("cursor")).toBe("2");
    expect(backlog.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });
});

describe("placementFor", () => {
  const a = task();
  const b = task();
  const c = task();
  const others = [a, b, c];

  it("names both neighbours on an unfiltered board", () => {
    expect(placementFor(others, 1, { filtered: false, hasMore: false })).toEqual({
      above: a.id,
      below: b.id,
    });
    expect(placementFor(others, 0, { filtered: false, hasMore: false })).toEqual({
      above: null,
      below: a.id,
    });
    expect(placementFor(others, 3, { filtered: false, hasMore: false })).toEqual({
      above: c.id,
      below: null,
    });
    expect(placementFor([], 0, { filtered: false, hasMore: false })).toEqual({
      above: null,
      below: null,
    });
  });

  it("leaves the side past the loaded cards unnamed", () => {
    expect(placementFor(others, 3, { filtered: false, hasMore: true })).toEqual({ above: c.id });
  });

  it("names one neighbour when filters hide cards in between", () => {
    expect(placementFor(others, 1, { filtered: true, hasMore: false })).toEqual({ above: a.id });
    expect(placementFor(others, 0, { filtered: true, hasMore: false })).toEqual({ below: a.id });
    expect(placementFor([], 0, { filtered: true, hasMore: false })).toEqual({});
  });
});
