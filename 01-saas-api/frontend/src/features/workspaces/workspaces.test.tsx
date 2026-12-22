import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import { readProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import { readBody, workspacesResponse } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { tenantRow, workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import { rememberWorkspace } from "./last-workspace";
import { permissionsFor } from "./permissions";
import { slugify } from "./slug";

const HARBOR = workspaceRow();
const NORTH = workspaceRow({
  id: "0190c7e0-0000-7000-8000-0000000000w2",
  name: "Northwind",
  slug: "northwind",
  role: "MEMBER",
});

type Row = ReturnType<typeof workspaceRow>;

/** Signed in, with `rows` as the workspace list (changeable) and a summary per workspace. */
function signedInWith(initial: Row[]) {
  const state = { rows: initial, listCalls: 0 };
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    http.get("*/api/v1/tenants", () => {
      state.listCalls += 1;
      return HttpResponse.json({ status: "success", data: { tenants: state.rows } });
    }),
    http.get("*/api/v1/tenants/:id", ({ params }) => {
      const row = state.rows.find((r) => r.id === params.id);
      if (!row) return problem(403, "TENANT_ACCESS_DENIED");
      return HttpResponse.json({
        status: "success",
        data: { tenant: { ...tenantRow(row), memberCount: 4, projectCount: 0 } },
      });
    }),
  );
  return state;
}

beforeEach(() => {
  localStorage.clear();
});

describe("home", () => {
  it("opens the last workspace used", async () => {
    signedInWith([NORTH, HARBOR]);
    rememberWorkspace(HARBOR.id);
    const app = renderApp("/");

    expect(await screen.findByRole("heading", { name: "Harbor Labs" })).toBeInTheDocument();
    expect(app.location().pathname).toBe(`/w/${HARBOR.id}`);
  });

  it("opens the newest workspace when the last one is gone", async () => {
    signedInWith([NORTH, HARBOR]);
    rememberWorkspace("0190c7e0-0000-7000-8000-00000000dead");
    const app = renderApp("/");

    expect(await screen.findByRole("heading", { name: "Northwind" })).toBeInTheDocument();
    expect(app.location().pathname).toBe(`/w/${NORTH.id}`);
  });

  it("offers to create a workspace when the user has none", async () => {
    signedInWith([]);
    renderApp("/");

    expect(
      await screen.findByRole("heading", { name: "Create your first workspace" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Workspace name")).toHaveFocus();
  });
});

describe("create workspace", () => {
  it("creates it, with a short name from the name, and opens it", async () => {
    const state = signedInWith([]);
    const bodies: unknown[] = [];
    const keys: (string | null)[] = [];
    server.use(
      http.post("*/api/v1/tenants", async ({ request }) => {
        bodies.push(await request.json());
        keys.push(request.headers.get("Idempotency-Key"));
        const created = workspaceRow({ name: "Café Ops (EU)", slug: "cafe-ops-eu" });
        state.rows = [created];
        return HttpResponse.json(
          { status: "success", data: { tenant: tenantRow(created) } },
          { status: 201 },
        );
      }),
    );
    const user = userEvent.setup();
    const app = renderApp("/");

    await user.type(await screen.findByLabelText("Workspace name"), "Café Ops (EU)");
    expect(screen.getByLabelText("Short name")).toHaveValue("cafe-ops-eu");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    expect(await screen.findByRole("heading", { name: "Café Ops (EU)" })).toBeInTheDocument();
    expect(app.location().pathname).toBe(`/w/${HARBOR.id}`);
    expect(screen.getByText("Owner", { selector: "[data-slot=badge]" })).toBeInTheDocument();
    expect(bodies).toEqual([{ name: "Café Ops (EU)", slug: "cafe-ops-eu" }]);
    // A retry after a lost response can't make a second workspace.
    expect(keys).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)]);
  });

  it("stops following the name once the short name is edited", async () => {
    signedInWith([]);
    const user = userEvent.setup();
    renderApp("/");

    await user.type(await screen.findByLabelText("Workspace name"), "Harbor");
    await user.clear(screen.getByLabelText("Short name"));
    await user.type(screen.getByLabelText("Short name"), "hbr");
    await user.type(screen.getByLabelText("Workspace name"), " Labs");

    expect(screen.getByLabelText("Short name")).toHaveValue("hbr");
  });

  it("checks the short name before sending", async () => {
    signedInWith([]);
    const user = userEvent.setup();
    renderApp("/");

    await user.type(await screen.findByLabelText("Workspace name"), "Harbor");
    await user.clear(screen.getByLabelText("Short name"));
    await user.type(screen.getByLabelText("Short name"), "Harbor Labs");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    expect(
      await screen.findByText(
        "Use lowercase letters, numbers and single hyphens, like harbor-labs",
      ),
    ).toBeInTheDocument();
  });

  it("WORKSPACE_SLUG_TAKEN: the short name is taken", async () => {
    signedInWith([]);
    server.use(http.post("*/api/v1/tenants", () => problem(409, "WORKSPACE_SLUG_TAKEN")));
    const user = userEvent.setup();
    renderApp("/");

    await user.type(await screen.findByLabelText("Workspace name"), "Harbor Labs");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    expect(
      await screen.findByText(
        "Another workspace already uses this short name. Try a different one.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Short name")).toHaveFocus();
  });
});

describe("switching workspaces", () => {
  it("lists every workspace with the role, and switching drops the last one's data", async () => {
    signedInWith([HARBOR, NORTH]);
    const user = userEvent.setup();
    const app = renderApp(`/w/${HARBOR.id}`);
    await screen.findByRole("heading", { name: "Harbor Labs" });
    await waitFor(() => {
      expect(
        app.queryClient.getQueryCache().findAll({ queryKey: qk.w(HARBOR.id) }),
      ).not.toHaveLength(0);
    });

    await user.click(screen.getByRole("button", { name: /^Workspace: Harbor Labs/ }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /Harbor Labs.*Owner/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(within(menu).getByRole("menuitem", { name: /Northwind.*Member/ }));

    expect(await screen.findByRole("heading", { name: "Northwind" })).toBeInTheDocument();
    expect(app.location().pathname).toBe(`/w/${NORTH.id}`);
    expect(app.queryClient.getQueryCache().findAll({ queryKey: qk.w(HARBOR.id) })).toHaveLength(0);
  });

  it("a workspace the user isn't in sends them home, saying so", async () => {
    signedInWith([NORTH]);
    const app = renderApp("/w/0190c7e0-0000-7000-8000-00000000dead");

    expect(await screen.findByRole("heading", { name: "Northwind" })).toBeInTheDocument();
    expect(app.location().pathname).toBe(`/w/${NORTH.id}`);
    expect(await screen.findByText("You don't have access to that workspace")).toBeInTheDocument();
  });
});

describe("losing access", () => {
  it("TENANT_ACCESS_DENIED: drops the workspace and moves to another one", async () => {
    const state = signedInWith([HARBOR, NORTH]);
    rememberWorkspace(HARBOR.id);
    const app = renderApp(`/w/${HARBOR.id}`);
    await screen.findByRole("heading", { name: "Harbor Labs" });

    // Removed from Harbor Labs elsewhere; its next call is refused.
    state.rows = [NORTH];
    await app.queryClient.invalidateQueries({ queryKey: qk.w(HARBOR.id) });

    expect(
      await screen.findByText("You no longer have access to that workspace"),
    ).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Northwind" })).toBeInTheDocument();
    expect(app.location().pathname).toBe(`/w/${NORTH.id}`);
    expect(localStorage.getItem("docket:last-workspace")).toBe(NORTH.id);
  });

  it("removed while the page is open: moves on when the list is refetched", async () => {
    const state = signedInWith([HARBOR, NORTH]);
    const app = renderApp(`/w/${HARBOR.id}`);
    await screen.findByRole("heading", { name: "Harbor Labs" });

    state.rows = [NORTH];
    await app.queryClient.invalidateQueries({ queryKey: qk.workspaces() });

    expect(await screen.findByRole("heading", { name: "Northwind" })).toBeInTheDocument();
  });
});

describe("roles", () => {
  it("a viewer sees no invitation to create; a member does", async () => {
    signedInWith([{ ...HARBOR, role: "VIEWER" }]);
    renderApp(`/w/${HARBOR.id}`);
    expect(
      await screen.findByText(/You'll see them here once a teammate creates one/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/The projects you create/)).not.toBeInTheDocument();
  });

  it("INSUFFICIENT_PERMISSIONS refetches the role, and the page follows it", async () => {
    const state = signedInWith([{ ...HARBOR, role: "MEMBER" }]);
    const app = renderApp(`/w/${HARBOR.id}`);
    expect(await screen.findByText(/The projects you create will appear here/)).toBeInTheDocument();
    const before = state.listCalls;

    // Demoted elsewhere; the next write is refused.
    state.rows = [{ ...HARBOR, role: "VIEWER" }];
    server.use(http.post("*/api/v1/projects", () => problem(403, "INSUFFICIENT_PERMISSIONS")));
    // A write the page didn't handle itself (no onError): the central handler takes it.
    await app.queryClient
      .getMutationCache()
      .build(app.queryClient, {
        mutationFn: async () => {
          throw await readProblem(await fetch("/api/v1/projects", { method: "POST" }));
        },
      })
      .execute(undefined)
      .catch(() => undefined);

    expect(
      await screen.findByText(/You'll see them here once a teammate creates one/),
    ).toBeInTheDocument();
    expect(state.listCalls).toBeGreaterThan(before);
    expect(await screen.findByText("You don't have permission to do that")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Workspace: Harbor Labs/ })).toHaveTextContent(
      "Viewer",
    );
  });

  it("maps each role to what it may do", () => {
    expect(permissionsFor("VIEWER")).toEqual({ edit: false, admin: false, own: false });
    expect(permissionsFor("MEMBER")).toEqual({ edit: true, admin: false, own: false });
    expect(permissionsFor("ADMIN")).toEqual({ edit: true, admin: true, own: false });
    expect(permissionsFor("OWNER")).toEqual({ edit: true, admin: true, own: true });
  });
});

describe("wire format", () => {
  it("reads today's snake_case rows and batch 1's camelCase the same way", () => {
    const camel = {
      id: HARBOR.id,
      name: "Harbor Labs",
      slug: "harbor-labs",
      avatarUrl: null,
      enforce2fa: false,
      ssoRequired: false,
      allowedSsoDomains: [],
      membersCanCreateTokens: true,
      createdAt: HARBOR.createdAt,
      updatedAt: HARBOR.updatedAt,
      role: "OWNER",
    };
    const fromRows = readBody(workspacesResponse, {
      status: "success",
      data: { tenants: [HARBOR] },
    });
    const fromCamel = readBody(workspacesResponse, {
      status: "success",
      data: { tenants: [camel] },
    });
    expect(fromRows).toEqual(fromCamel);
    expect(fromRows.data.tenants[0]).toEqual(camel);
  });

  it("makes short names from names", () => {
    expect(slugify("Harbor Labs (EU)")).toBe("harbor-labs-eu");
    expect(slugify("  Café — Ops  ")).toBe("cafe-ops");
    expect(slugify("日本チーム")).toBe("");
    expect(slugify(`${"a".repeat(59)} b`)).toBe("a".repeat(59));
  });
});
