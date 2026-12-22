import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TrashItem, WorkspaceRole } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { project } from "@/test/fixtures/project";
import { workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import { arrange, settled } from "./arrange";
import { ExportCutOff, writeExport } from "./export-file";

const WS = workspaceRow();
const W = WS.id;
const LIVE = project({ id: "0190c7e0-0000-7000-8000-00000000p001", name: "Website" });
const DELETED_AT = "2026-12-10T10:00:00.000Z";

let serial = 0;
function item(overrides: Partial<TrashItem> = {}): TrashItem {
  const n = ++serial;
  return {
    id: `0190c7e0-0000-7000-d000-${String(n).padStart(12, "0")}`,
    entityType: "TASK",
    title: "Fix the login bug",
    projectId: LIVE.id,
    projectKey: "WEB",
    projectName: "Website",
    taskNumber: n,
    parentTaskId: null,
    parentTaskNumber: null,
    parentTaskTitle: null,
    deletedAt: "2026-12-12T10:00:00.000Z",
    expiresAt: "2027-01-11T10:00:00.000Z",
    ...overrides,
  };
}

/** A trashed project: its projectId is its own id. */
function trashedProject(overrides: Partial<TrashItem> = {}): TrashItem {
  const made = item({
    entityType: "PROJECT",
    title: "Old site",
    projectKey: "OLD",
    projectName: "Old site",
    taskNumber: null,
    ...overrides,
  });
  return { ...made, projectId: made.id };
}

/** A task of that project. */
function taskOf(project: TrashItem, overrides: Partial<TrashItem> = {}): TrashItem {
  return item({
    projectId: project.id,
    projectKey: project.projectKey,
    projectName: project.projectName,
    ...overrides,
  });
}

interface Backend {
  items: TrashItem[];
  restored: string[];
  /** Keys sent with restores, by item id. */
  keys: Record<string, string>;
  refuse?: Record<string, Response>;
  /** Keys another project already uses. */
  takenKeys?: string[];
  /** Items per page (the app asks for 50). */
  pageSize?: number;
  /** The cursors pages were asked for. */
  cursors: (string | null)[];
}

function backend(items: TrashItem[] = [], role: WorkspaceRole = "OWNER"): Backend {
  const state: Backend = { items, restored: [], keys: {}, cursors: [] };
  const ok = (data: unknown) => HttpResponse.json({ status: "success", data });
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    http.get("*/api/v1/tenants", () => ok({ tenants: [{ ...WS, role }] })),
    http.get("*/api/v1/projects", () =>
      ok({ projects: [LIVE], pageInfo: { hasNextPage: false, endCursor: null } }),
    ),
    http.get("*/api/v1/trash", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const cursor = query.get("cursor");
      state.cursors.push(cursor);
      const size = state.pageSize ?? Number(query.get("limit"));
      const from = cursor ? Number(cursor) : 0;
      const more = from + size < state.items.length;
      return ok({
        items: state.items.slice(from, from + size),
        pageInfo: { hasNextPage: more, endCursor: more ? String(from + size) : null },
      });
    }),
    http.post("*/api/v1/trash/:id/restore", async ({ params, request }) => {
      const id = String(params.id);
      const text = await request.text();
      const body = (text ? JSON.parse(text) : {}) as { key?: string };
      if (body.key) {
        if (state.takenKeys?.includes(body.key)) return problem(409, "PROJECT_KEY_ALREADY_EXISTS");
        state.keys[id] = body.key;
      } else {
        const refused = state.refuse?.[id];
        if (refused) return refused;
      }
      const target = state.items.find((i) => i.id === id);
      if (!target) return problem(404, "TRASH_ITEM_NOT_FOUND");
      state.restored.push(id);
      // A project brings back the tasks deleted with it.
      state.items = state.items.filter(
        (i) => i.id !== id && !(i.projectId === id && i.deletedAt === target.deletedAt),
      );
      // The item under its resulting key: a project's new one when it was given one.
      const projectKey =
        target.entityType === "PROJECT" ? (body.key ?? target.projectKey) : target.projectKey;
      return ok({
        restored: {
          id,
          entityType: target.entityType,
          title: target.title,
          projectKey,
          taskNumber: target.taskNumber,
          taskKey: target.taskNumber === null ? null : `${projectKey}-${String(target.taskNumber)}`,
        },
      });
    }),
  );
  return state;
}

const trashPath = `/w/${W}/settings/trash`;
const exportPath = `/w/${W}/settings/export`;

describe("arrange", () => {
  it("folds a project's tasks into it and points earlier ones at it", () => {
    const gone = trashedProject({ deletedAt: DELETED_AT });
    const withIt = taskOf(gone, { deletedAt: DELETED_AT });
    const earlier = taskOf(gone, { deletedAt: "2026-12-01T10:00:00.000Z" });
    const live = item();
    const entries = arrange([withIt, gone, earlier, live]);
    expect(
      entries.map((e) => [e.item.id, e.withTasks, e.blockedBy?.kind, e.blockedBy?.row.id]),
    ).toEqual([
      [gone.id, 1, undefined, undefined],
      [earlier.id, 0, "project", gone.id],
      [live.id, 0, undefined, undefined],
    ]);
  });

  it("folds subtasks deleted with their parent, and points later ones at its row", () => {
    const parent = item({ title: "Parent", deletedAt: DELETED_AT });
    const child = item({ parentTaskId: parent.id, deletedAt: DELETED_AT });
    const grandchild = item({ parentTaskId: child.id, deletedAt: DELETED_AT });
    const before = item({ parentTaskId: child.id, deletedAt: "2026-12-01T10:00:00.000Z" });
    const entries = arrange([grandchild, child, parent, before]);
    expect(
      entries.map((e) => [e.item.id, e.withSubtasks, e.blockedBy?.kind, e.blockedBy?.row.id]),
    ).toEqual([
      [parent.id, 2, undefined, undefined],
      [before.id, 0, "parent", parent.id],
    ]);
    expect(entries[1]?.parent?.id).toBe(child.id);
  });

  it("holds back the last timestamp while more pages wait", () => {
    const a = item({ deletedAt: "2026-12-12T10:00:00.000Z" });
    const b = item({ deletedAt: DELETED_AT });
    const c = item({ deletedAt: DELETED_AT });
    expect(settled([a, b, c], true)).toEqual([a]);
    expect(settled([a, b, c], false)).toEqual([a, b, c]);
  });
});

describe("trash", () => {
  it("restores a task, then offers to open it", async () => {
    const task = item();
    const state = backend([task]);
    const user = userEvent.setup();
    const app = renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    expect(await list.findByText("Task in Website")).toBeVisible();
    expect(list.getByText(`WEB-${String(task.taskNumber)}`)).toBeVisible();
    await user.click(list.getByRole("button", { name: "Restore Fix the login bug" }));

    expect(await screen.findByText("Fix the login bug restored")).toBeVisible();
    expect(state.restored).toEqual([task.id]);
    expect(await screen.findByText("The trash is empty")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Trash", level: 2 })).toHaveFocus();
    });
    await user.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => {
      expect(app.location().pathname).toBe(`/w/${W}/projects/${LIVE.id}/tasks/${task.id}`);
    });
  });

  it("restores a project with its tasks, and links a task to its deleted project", async () => {
    const gone = trashedProject({ deletedAt: DELETED_AT });
    const withIt = taskOf(gone, { title: "Went with it", deletedAt: DELETED_AT });
    const earlier = taskOf(gone, {
      title: "Deleted before",
      deletedAt: "2026-12-01T10:00:00.000Z",
    });
    // The API's order: newest first, and the project after the tasks deleted with it.
    const state = backend([withIt, gone, earlier]);
    const user = userEvent.setup();
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    expect(list.getByText("Project, with 1 task")).toBeVisible();
    expect(list.getByText("OLD")).toBeVisible();
    expect(list.getByText(`OLD-${String(earlier.taskNumber)}`)).toBeVisible();
    expect(list.queryByText("Went with it")).toBeNull();
    expect(list.queryByRole("button", { name: "Restore Deleted before" })).toBeNull();
    await user.click(list.getByRole("button", { name: /^Restore its project first/ }));
    expect(document.getElementById(`trash-${gone.id}`)).toHaveFocus();

    await user.click(list.getByRole("button", { name: "Restore Old site" }));
    expect(await screen.findByText("Old site restored")).toBeVisible();
    expect(state.restored).toEqual([gone.id]);
    // Its earlier task can now come back on its own.
    expect(await screen.findByRole("button", { name: "Restore Deleted before" })).toBeVisible();
  });

  it("says why a restore was refused", async () => {
    const sub = item({ title: "A subtask" });
    const state = backend([sub]);
    state.refuse = { [sub.id]: problem(409, "PARENT_TASK_DELETED") };
    const user = userEvent.setup();
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    await user.click(list.getByRole("button", { name: "Restore A subtask" }));
    expect(await screen.findByText(/Its parent task is in the trash/)).toBeVisible();
    expect(state.restored).toEqual([]);
  });

  it("restores a project whose key was taken under a new key", async () => {
    const gone = trashedProject();
    const state = backend([gone]);
    state.refuse = { [gone.id]: problem(409, "PROJECT_KEY_ALREADY_EXISTS") };
    state.takenKeys = ["WEB"];
    const user = userEvent.setup();
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    await user.click(list.getByRole("button", { name: "Restore Old site" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Restore with a new key" }));
    expect(dialog.getByText(/Another project now uses the key OLD\./)).toBeVisible();
    const key = dialog.getByLabelText("New key");
    expect(key).toHaveFocus();

    await user.type(key, "web");
    await user.click(dialog.getByRole("button", { name: "Restore" }));
    expect(
      await dialog.findByText(/Another project in this workspace uses this key/),
    ).toBeVisible();

    await user.clear(key);
    await user.type(key, "oldweb");
    await user.click(dialog.getByRole("button", { name: "Restore" }));
    expect(await screen.findByText("Old site restored as OLDWEB")).toBeVisible();
    expect(screen.getByText(/Its key is now OLDWEB/)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(state.keys).toEqual({ [gone.id]: "OLDWEB" });
    expect(state.restored).toEqual([gone.id]);
  });

  it("names a restored project by the key the server answers with", async () => {
    const gone = trashedProject();
    backend([gone]);
    // The server's answer wins over what the page sent (none here).
    server.use(
      http.post("*/api/v1/trash/:id/restore", () =>
        HttpResponse.json({
          status: "success",
          data: {
            restored: {
              id: gone.id,
              entityType: "PROJECT",
              title: "Old site",
              projectKey: "OLD2",
              taskNumber: null,
              taskKey: null,
            },
          },
        }),
      ),
    );
    const user = userEvent.setup();
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    await user.click(list.getByRole("button", { name: "Restore Old site" }));
    expect(await screen.findByText("Old site restored as OLD2")).toBeVisible();
    expect(screen.getByText(/Its key is now OLD2/)).toBeVisible();
  });

  it("names a subtask's parent and asks for the parent first", async () => {
    const parent = item({ title: "Parent task", deletedAt: DELETED_AT });
    const sub = item({
      title: "Later subtask",
      parentTaskId: parent.id,
      parentTaskNumber: parent.taskNumber,
      parentTaskTitle: parent.title,
      deletedAt: "2026-12-01T10:00:00.000Z",
    });
    const orphan = item({
      title: "Live parent's subtask",
      parentTaskId: LIVE.id,
      parentTaskNumber: 7,
      parentTaskTitle: "Live parent",
    });
    backend([orphan, parent, sub]);
    const user = userEvent.setup();
    const app = renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    expect(list.getByText(`Subtask of WEB-${String(parent.taskNumber)} in Website`)).toBeVisible();
    expect(list.queryByRole("button", { name: "Restore Later subtask" })).toBeNull();
    await user.click(list.getByRole("button", { name: /^Restore its parent first/ }));
    expect(document.getElementById(`trash-${parent.id}`)).toHaveFocus();

    // A parent that isn't in the trash: named by its key, a link to it.
    expect(
      list.getByText((_, el) => el?.textContent === "Subtask of WEB-7 in Website"),
    ).toBeVisible();
    await user.click(list.getByRole("link", { name: "WEB-7" }));
    await waitFor(() => {
      expect(app.location().pathname).toBe(`/w/${W}/projects/${LIVE.id}/tasks/${LIVE.id}`);
    });
  });

  it("shows older items a page at a time", async () => {
    const items = Array.from({ length: 5 }, (_, i) =>
      item({
        title: `Task ${String(i + 1)}`,
        deletedAt: `2026-12-1${String(5 - i)}T10:00:00.000Z`,
      }),
    );
    const state = backend(items);
    state.pageSize = 3;
    const user = userEvent.setup();
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    // The page's last timestamp waits for the next page (it may belong with a row there).
    expect(list.getAllByRole("listitem")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Show older" }));
    await waitFor(() => {
      expect(list.getAllByRole("listitem")).toHaveLength(5);
    });
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
    expect(state.cursors).toEqual([null, "3"]);
  });

  it("keeps the list when older items fail to load", async () => {
    const items = Array.from({ length: 4 }, (_, i) =>
      item({
        title: `Task ${String(i + 1)}`,
        deletedAt: `2026-12-1${String(5 - i)}T10:00:00.000Z`,
      }),
    );
    const state = backend(items);
    state.pageSize = 3;
    server.use(
      http.get("*/api/v1/trash", ({ request }) =>
        new URL(request.url).searchParams.get("cursor")
          ? problem(400, "INVALID_PAGINATION_CURSOR")
          : undefined,
      ),
    );
    const user = userEvent.setup();
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    await user.click(screen.getByRole("button", { name: "Show older" }));
    expect(await screen.findByText("Older items didn't load. Try again.")).toBeVisible();
    expect(list.getAllByRole("listitem")).toHaveLength(2);
  });

  it("loads on when a whole page is one delete", async () => {
    const gone = trashedProject({ deletedAt: DELETED_AT });
    const tasks = Array.from({ length: 4 }, () => taskOf(gone, { deletedAt: DELETED_AT }));
    const state = backend([...tasks, gone]);
    state.pageSize = 3;
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    expect(list.getByText("Project, with 4 tasks")).toBeVisible();
    expect(list.getAllByRole("listitem")).toHaveLength(1);
    expect(state.cursors).toEqual([null, "3"]);
  });

  it("shows an empty trash, and keeps admins out of export", async () => {
    backend([], "ADMIN");
    const user = userEvent.setup();
    renderApp(trashPath);
    expect(await screen.findByText("The trash is empty")).toBeVisible();
    const nav = within(screen.getByRole("navigation", { name: "Settings sections" }));
    expect(nav.queryByRole("link", { name: "Export" })).toBeNull();
    await user.click(nav.getByRole("link", { name: "Webhooks" }));
    expect(nav.getByRole("link", { name: "Trash" })).toBeVisible();
  });

  it("tells admins who open export that it's for owners", async () => {
    backend([], "ADMIN");
    renderApp(exportPath);
    expect(await screen.findByText("Only owners can export the workspace")).toBeVisible();
  });
});

/** An export body: these chunks, then (optionally) a broken connection. */
function exportStream(chunks: string[], breakOff = false) {
  const encoder = new TextEncoder();
  const queue = [...chunks];
  // One chunk per read, so a break lands mid-body, after the response has started.
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next !== undefined) controller.enqueue(encoder.encode(next));
      else if (breakOff) controller.error(new TypeError("network error"));
      else controller.close();
    },
  });
}

function exportBackend(body: () => ReadableStream<Uint8Array> | Response) {
  backend();
  server.use(
    http.post("*/api/v1/tenants/:id/export", () => {
      const made = body();
      return made instanceof Response
        ? made
        : new HttpResponse(made, { headers: { "Content-Type": "application/x-ndjson" } });
    }),
  );
}

/** jsdom has no object URLs: the fallback download gets these. */
function stubObjectUrl(create: (blob: Blob) => string) {
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: () => undefined });
}

const LINES = ['{"type":"project","data":{}}\n', '{"type":"task","data":{}}\n'];
const END = '{"type":"end","counts":{"project":1,"task":1,"audit_log":0}}\n';

/** A target that records what reached it. */
function recordingTarget() {
  const abort = vi.fn();
  const finish = vi.fn();
  const written: string[] = [];
  const decoder = new TextDecoder();
  const writable = new WritableStream<Uint8Array>({
    write: (chunk) => {
      written.push(decoder.decode(chunk));
    },
    abort,
  });
  return { target: { writable, finish }, abort, finish, written };
}

describe("writeExport", () => {
  it("aborts the file when the connection breaks mid-stream", async () => {
    // (MSW turns an erroring body into an empty one, so this is checked here, not via fetch.)
    const abort = vi.fn();
    const finish = vi.fn();
    const target = { writable: new WritableStream<Uint8Array>({ abort }), finish };
    await expect(
      writeExport(exportStream(LINES, true), target, () => undefined, new AbortController().signal),
    ).rejects.toThrow("network error");
    expect(abort).toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
  });

  it("finishes on the end line, split across chunks, and returns its counts", async () => {
    const { target, finish, written } = recordingTarget();
    const half = END.length / 2;
    const result = await writeExport(
      exportStream([...LINES, END.slice(0, half), END.slice(half)]),
      target,
      () => undefined,
      new AbortController().signal,
    );
    expect(result.counts).toEqual({ project: 1, task: 1, audit_log: 0 });
    expect(result.bytes).toBe(new TextEncoder().encode([...LINES, END].join("")).length);
    expect(written.join("")).toBe([...LINES, END].join(""));
    expect(finish).toHaveBeenCalledOnce();
  });

  it.each([
    ["ends cleanly between lines but without the end line", LINES],
    ["has data after the end line", [...LINES, END, '{"type":"task","data":{}}\n']],
    ["ends with a malformed end line", [...LINES, '{"type":"end","counts":{"task":-1}}\n']],
    ["sends nothing", []],
  ])("rejects an export that %s", async (_, chunks) => {
    const { target, abort, finish } = recordingTarget();
    await expect(
      writeExport(exportStream(chunks), target, () => undefined, new AbortController().signal),
    ).rejects.toThrow(ExportCutOff);
    expect(abort).toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
  });
});

describe("export", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // jsdom has neither: remove what a test put there.
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });

  it("downloads the file where the browser can't stream to disk", async () => {
    exportBackend(() => exportStream([...LINES, END]));
    const blobs: Blob[] = [];
    stubObjectUrl((blob) => {
      blobs.push(blob);
      return "blob:export";
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderApp(exportPath);

    await user.click(await screen.findByRole("button", { name: "Export workspace" }));
    expect(
      await screen.findByText(
        /^Saved harbor-labs-export-\d{4}-\d{2}-\d{2}\.ndjson \(.+\): 1 project, 1 task, 0 audit log entries\.$/,
      ),
    ).toBeVisible();
    expect(click).toHaveBeenCalledOnce();
    expect(await blobs[0]?.text()).toBe([...LINES, END].join(""));
  });

  it("treats an export without the end line as cut off", async () => {
    exportBackend(() => exportStream(LINES));
    const createObjectURL = vi.fn(() => "blob:export");
    stubObjectUrl(createObjectURL);
    const user = userEvent.setup();
    renderApp(exportPath);

    await user.click(await screen.findByRole("button", { name: "Export workspace" }));
    expect(await screen.findByText("The export didn't finish")).toBeVisible();
    expect(screen.getByText(/The file was cut off before the end/)).toBeVisible();
    expect(screen.queryByText(/^Saved/)).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("reports a cut-off export and saves nothing", async () => {
    exportBackend(() => exportStream([LINES[0] ?? "", '{"type":"ta']));
    const createObjectURL = vi.fn(() => "blob:export");
    stubObjectUrl(createObjectURL);
    const user = userEvent.setup();
    renderApp(exportPath);

    await user.click(await screen.findByRole("button", { name: "Export workspace" }));
    expect(await screen.findByText("The export didn't finish")).toBeVisible();
    expect(screen.getByText(/cut off before the end/)).toBeVisible();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("streams to the chosen file, and aborts it if the data ends mid-line", async () => {
    exportBackend(() => exportStream([LINES[0] ?? "", '{"type":"ta']));
    const written: Uint8Array[] = [];
    const aborted = vi.fn();
    const picker = vi.fn(() =>
      Promise.resolve({
        createWritable: () =>
          Promise.resolve(
            new WritableStream<Uint8Array>({
              write: (chunk) => {
                written.push(chunk);
              },
              abort: aborted,
            }),
          ),
      }),
    );
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = picker;
    const user = userEvent.setup();
    renderApp(exportPath);

    await user.click(await screen.findByRole("button", { name: "Export workspace" }));
    expect(await screen.findByText(/The file was cut off before the end/)).toBeVisible();
    const options = picker.mock.calls[0] as unknown as [{ suggestedName: string }];
    expect(options[0].suggestedName).toMatch(/^harbor-labs-export-/);
    expect(aborted).toHaveBeenCalled();
  });

  it("shows the API's refusal", async () => {
    exportBackend(() => problem(429, "RATE_LIMIT_EXCEEDED"));
    const user = userEvent.setup();
    renderApp(exportPath);

    await user.click(await screen.findByRole("button", { name: "Export workspace" }));
    expect(await screen.findByText("The export didn't finish")).toBeVisible();
    expect(screen.getByText(/Too many requests/)).toBeVisible();
  });
});
