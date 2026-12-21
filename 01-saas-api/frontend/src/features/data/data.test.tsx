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

import { arrange } from "./arrange";
import { writeExport } from "./export-file";

const WS = workspaceRow();
const W = WS.id;
const LIVE = project({ id: "0190c7e0-0000-7000-8000-00000000p001", name: "Website" });
const DELETED_AT = "2026-12-10T10:00:00.000Z";

let serial = 0;
function item(overrides: Partial<TrashItem> = {}): TrashItem {
  return {
    id: `0190c7e0-0000-7000-d000-${String(++serial).padStart(12, "0")}`,
    entityType: "TASK",
    title: "Fix the login bug",
    projectId: LIVE.id,
    deletedAt: "2026-12-12T10:00:00.000Z",
    expiresAt: "2027-01-11T10:00:00.000Z",
    ...overrides,
  };
}

interface Backend {
  items: TrashItem[];
  restored: string[];
  /** Keys sent with restores, by item id. */
  keys: Record<string, string>;
  refuse?: Record<string, Response>;
  /** Keys another project already uses. */
  takenKeys?: string[];
}

function backend(items: TrashItem[] = [], role: WorkspaceRole = "OWNER"): Backend {
  const state: Backend = { items, restored: [], keys: {} };
  const ok = (data: unknown) => HttpResponse.json({ status: "success", data });
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    http.get("*/api/v1/tenants", () => ok({ tenants: [{ ...WS, role }] })),
    http.get("*/api/v1/projects", () =>
      ok({ projects: [LIVE], pageInfo: { hasNextPage: false, endCursor: null } }),
    ),
    http.get("*/api/v1/trash", () => ok({ items: state.items })),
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
      state.restored.push(id);
      // A project brings back the tasks deleted with it.
      state.items = state.items.filter(
        (i) => i.id !== id && !(i.projectId === id && i.deletedAt === target?.deletedAt),
      );
      return ok({ restored: { id, entityType: target?.entityType } });
    }),
  );
  return state;
}

const trashPath = `/w/${W}/settings/trash`;
const exportPath = `/w/${W}/settings/export`;

describe("arrange", () => {
  it("folds a project's tasks into it and points earlier ones at it", () => {
    const gone = item({ entityType: "PROJECT", title: "Old site", deletedAt: DELETED_AT });
    gone.projectId = gone.id;
    const withIt = item({ projectId: gone.id, deletedAt: DELETED_AT });
    const earlier = item({ projectId: gone.id, deletedAt: "2026-12-01T10:00:00.000Z" });
    const live = item();
    const entries = arrange([gone, withIt, earlier, live], (id) =>
      id === LIVE.id ? "Website" : null,
    );
    expect(entries.map((e) => [e.item.id, e.withTasks, e.blockedBy?.id, e.projectName])).toEqual([
      [gone.id, 1, undefined, null],
      [earlier.id, 0, gone.id, "Old site"],
      [live.id, 0, undefined, "Website"],
    ]);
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
    const gone = item({ entityType: "PROJECT", title: "Old site", deletedAt: DELETED_AT });
    gone.projectId = gone.id;
    const withIt = item({ title: "Went with it", projectId: gone.id, deletedAt: DELETED_AT });
    const earlier = item({
      title: "Deleted before",
      projectId: gone.id,
      deletedAt: "2026-12-01T10:00:00.000Z",
    });
    const state = backend([gone, withIt, earlier]);
    const user = userEvent.setup();
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    expect(list.getByText("Project, with 1 task")).toBeVisible();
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
    const gone = item({ entityType: "PROJECT", title: "Old site" });
    gone.projectId = gone.id;
    const state = backend([gone]);
    state.refuse = { [gone.id]: problem(409, "PROJECT_KEY_ALREADY_EXISTS") };
    state.takenKeys = ["WEB"];
    const user = userEvent.setup();
    renderApp(trashPath);

    const list = within(await screen.findByRole("list", { name: "Trash" }));
    await user.click(list.getByRole("button", { name: "Restore Old site" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Restore with a new key" }));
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
    expect(await screen.findByText("Old site restored")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(state.keys).toEqual({ [gone.id]: "OLDWEB" });
    expect(state.restored).toEqual([gone.id]);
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
    exportBackend(() => exportStream(LINES));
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
      await screen.findByText(/^Saved harbor-labs-export-\d{4}-\d{2}-\d{2}\.ndjson/),
    ).toBeVisible();
    expect(click).toHaveBeenCalledOnce();
    expect(await blobs[0]?.text()).toBe(LINES.join(""));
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
