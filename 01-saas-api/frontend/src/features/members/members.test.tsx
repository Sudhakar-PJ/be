import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import type { WorkspaceRole } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { memberRow } from "@/test/fixtures/project";
import { userProfile } from "@/test/fixtures/user";
import { workspaceRow } from "@/test/fixtures/workspace";
import { meHandler, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

const ME = userProfile().id;
const DANA = "0190c7e0-0000-7000-8000-0000000000d1";
const SAM = "0190c7e0-0000-7000-8000-0000000000d2";
const WS = workspaceRow();
const W = WS.id;

interface Member {
  userId: string;
  name: string;
  role: WorkspaceRole;
}
interface Invite {
  id: string;
  email: string;
  role: string;
}
interface Backend {
  members: Member[];
  invitations: Invite[];
  calls: { method: string; path: string; body?: unknown }[];
  /** Answers a write instead of the in-memory API when it returns a response. */
  fail?: ((method: string, path: string) => Response | undefined) | undefined;
}

/** Signed in as Priya (ME), whose role is whatever the member list says. */
function backend(members: Member[], invitations: Invite[] = []): Backend {
  const state: Backend = { members, invitations, calls: [] };
  const roleOfMe = () => state.members.find((m) => m.userId === ME)?.role;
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
    http.get("*/api/v1/tenants", () => {
      const role = roleOfMe();
      return HttpResponse.json({
        status: "success",
        data: { tenants: role ? [{ ...WS, role }] : [] },
      });
    }),
    http.get("*/api/v1/tenants/:id/members", () =>
      HttpResponse.json({
        status: "success",
        data: { members: state.members.map((m) => memberRow(m.userId, m.name, m.role)) },
      }),
    ),
    http.patch("*/api/v1/tenants/:id/members/:userId", async ({ request, params }) => {
      const failed = await record(request, `members/${String(params.userId)}`);
      if (failed) return failed;
      const { role } = (await request.json()) as { role: WorkspaceRole };
      const target = state.members.find((m) => m.userId === params.userId);
      if (!target) return problem(404, "MEMBER_NOT_FOUND");
      target.role = role;
      return HttpResponse.json({ status: "success", message: "Member role updated" });
    }),
    http.delete("*/api/v1/tenants/:id/members/:userId", async ({ request, params }) => {
      const failed = await record(request, `members/${String(params.userId)}`);
      if (failed) return failed;
      state.members = state.members.filter((m) => m.userId !== params.userId);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("*/api/v1/tenants/:id/transfer-ownership", async ({ request }) => {
      const failed = await record(request, "transfer-ownership");
      if (failed) return failed;
      const { newOwnerId } = (await request.json()) as { newOwnerId: string };
      for (const m of state.members) {
        if (m.userId === newOwnerId) m.role = "OWNER";
        if (m.userId === ME) m.role = "ADMIN";
      }
      return HttpResponse.json({ status: "success" });
    }),
    http.get("*/api/v1/tenants/:id/invitations", () =>
      HttpResponse.json({
        status: "success",
        data: {
          invitations: state.invitations.map((i) => ({
            ...i,
            invitedBy: ME,
            status: "PENDING",
            expiresAt: new Date(Date.now() + 6.2 * 86_400_000).toISOString(),
            createdAt: "2026-12-17T10:00:00.000Z",
          })),
        },
      }),
    ),
    http.post("*/api/v1/tenants/:id/invitations", async ({ request }) => {
      const failed = await record(request, "invitations");
      if (failed) return failed;
      const { email, role } = (await request.json()) as { email: string; role: string };
      const id = `0190c7e0-0000-7000-b000-00000000000${String(state.invitations.length + 1)}`;
      state.invitations.unshift({ id, email, role });
      return HttpResponse.json(
        {
          status: "success",
          data: {
            invitation: {
              id,
              email,
              role,
              status: "PENDING",
              invitedBy: ME,
              expiresAt: "2026-12-25T00:00:00.000Z",
              createdAt: "2026-12-18T10:00:00.000Z",
            },
            inviteToken: "raw-invite-token",
          },
        },
        { status: 201 },
      );
    }),
    http.post("*/api/v1/tenants/:id/invitations/:inviteId/resend", async ({ request, params }) => {
      const failed = await record(request, `invitations/${String(params.inviteId)}/resend`);
      if (failed) return failed;
      const invitation = state.invitations.find((i) => i.id === params.inviteId);
      return HttpResponse.json({
        status: "success",
        data: { invitation: { ...invitation, status: "PENDING" }, inviteToken: "a-new-token" },
      });
    }),
    http.delete("*/api/v1/tenants/:id/invitations/:inviteId", async ({ request, params }) => {
      const failed = await record(request, `invitations/${String(params.inviteId)}`);
      if (failed) return failed;
      state.invitations = state.invitations.filter((i) => i.id !== params.inviteId);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return state;
}

const path = `/w/${W}/settings/members`;
const priya = (role: WorkspaceRole): Member => ({ userId: ME, name: "Priya Raman", role });
const dana = (role: WorkspaceRole = "MEMBER"): Member => ({
  userId: DANA,
  name: "Dana Whitfield",
  role,
});
const sam = (role: WorkspaceRole = "VIEWER"): Member => ({ userId: SAM, name: "Sam Okafor", role });

async function pickRole(user: ReturnType<typeof userEvent.setup>, name: string, role: string) {
  await user.click(await screen.findByRole("combobox", { name: `Role of ${name}` }));
  await user.click(await screen.findByRole("option", { name: role }));
}
async function menu(user: ReturnType<typeof userEvent.setup>, name: string, item: string) {
  await user.click(await screen.findByRole("button", { name: `More actions for ${name}` }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

describe("workspace members (owners)", () => {
  it("changes another member's role at once", async () => {
    const user = userEvent.setup();
    const state = backend([priya("OWNER"), dana()]);
    renderApp(path);

    await pickRole(user, "Dana Whitfield", "Admin");

    expect(await screen.findByText("Dana Whitfield is now an admin")).toBeVisible();
    expect(state.calls).toEqual([
      { method: "PATCH", path: `members/${DANA}`, body: { role: "ADMIN" } },
    ]);
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "Role of Dana Whitfield" })).toHaveTextContent(
        "Admin",
      );
    });
  });

  it("the only owner can't lower their own role or leave, and is told why", async () => {
    const user = userEvent.setup();
    const state = backend([priya("OWNER"), dana()]);
    renderApp(path);

    await pickRole(user, "Priya Raman", "Admin");
    let dialog = await screen.findByRole("alertdialog", { name: "You can't change your role yet" });
    expect(within(dialog).getByText(/You're the only owner/)).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: /Become/ })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "OK" }));

    await menu(user, "Priya Raman", "Leave workspace");
    dialog = await screen.findByRole("alertdialog", { name: "You can't leave yet" });
    expect(within(dialog).getByText(/transfer ownership to them, first/)).toBeVisible();
    expect(state.calls).toEqual([]);
  });

  it("asks before an owner lowers their own role, then shows what the new role can do", async () => {
    const user = userEvent.setup();
    const state = backend([priya("OWNER"), dana("OWNER")]);
    renderApp(path);

    await pickRole(user, "Priya Raman", "Admin");
    const dialog = await screen.findByRole("alertdialog", { name: "Make yourself an admin?" });
    await user.click(within(dialog).getByRole("button", { name: "Become an admin" }));

    expect(await screen.findByText("You're now an admin")).toBeVisible();
    expect(state.calls).toEqual([
      { method: "PATCH", path: `members/${ME}`, body: { role: "ADMIN" } },
    ]);
    // The role is refetched: an admin sees the list without the owner's controls.
    expect(
      await screen.findByText("Only owners can change roles or remove members."),
    ).toBeVisible();
    expect(screen.queryByRole("combobox", { name: /Role of/ })).not.toBeInTheDocument();
  });

  it("shows the server's last-owner refusal in the dialog (another owner left meanwhile)", async () => {
    const user = userEvent.setup();
    const state = backend([priya("OWNER"), dana("OWNER")]);
    state.fail = () => problem(409, "LAST_OWNER_REQUIRED");
    renderApp(path);

    await pickRole(user, "Priya Raman", "Member");
    const dialog = await screen.findByRole("alertdialog", { name: "Make yourself a member?" });
    await user.click(within(dialog).getByRole("button", { name: "Become a member" }));

    expect(await within(dialog).findByText(/You're the only owner/)).toBeVisible();
  });

  it("asks before making someone an owner", async () => {
    const user = userEvent.setup();
    const state = backend([priya("OWNER"), dana()]);
    renderApp(path);

    await pickRole(user, "Dana Whitfield", "Owner");
    const dialog = await screen.findByRole("alertdialog", {
      name: "Make Dana Whitfield an owner?",
    });
    expect(state.calls).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Make owner" }));
    expect(await screen.findByText("Dana Whitfield is now an owner")).toBeVisible();
  });

  it("removes a member after confirming", async () => {
    const user = userEvent.setup();
    const state = backend([priya("OWNER"), dana(), sam()]);
    renderApp(path);

    await menu(user, "Sam Okafor", "Remove from workspace");
    const dialog = await screen.findByRole("alertdialog", { name: "Remove Sam Okafor?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove member" }));

    expect(await screen.findByText("Sam Okafor was removed")).toBeVisible();
    expect(state.calls).toEqual([{ method: "DELETE", path: `members/${SAM}`, body: undefined }]);
    await waitFor(() => {
      expect(screen.queryByText("Sam Okafor")).not.toBeInTheDocument();
    });
  });

  it("transfers ownership: the other member becomes owner, you an admin", async () => {
    const user = userEvent.setup();
    const state = backend([priya("OWNER"), dana()]);
    renderApp(path);

    await menu(user, "Dana Whitfield", "Transfer ownership");
    const dialog = await screen.findByRole("alertdialog", {
      name: "Make Dana Whitfield the owner?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Transfer ownership" }));

    expect(await screen.findByText("Dana Whitfield is now an owner")).toBeVisible();
    expect(state.calls).toEqual([
      { method: "POST", path: "transfer-ownership", body: { newOwnerId: DANA } },
    ]);
    expect(
      await screen.findByText("Only owners can change roles or remove members."),
    ).toBeVisible();
  });

  it("an owner who leaves goes home, and the workspace is gone from the app", async () => {
    const user = userEvent.setup();
    backend([priya("OWNER"), dana("OWNER")]);
    const app = renderApp(path);

    await menu(user, "Priya Raman", "Leave workspace");
    const dialog = await screen.findByRole("alertdialog", { name: "Leave Harbor Labs?" });
    await user.click(within(dialog).getByRole("button", { name: "Leave workspace" }));

    expect(await screen.findByText("You left Harbor Labs")).toBeVisible();
    await waitFor(() => {
      expect(app.location().pathname).not.toContain(W);
    });
  });
});

describe("workspace members (other roles)", () => {
  it("admins see members read-only and can invite", async () => {
    backend([priya("ADMIN"), dana("OWNER")]);
    renderApp(path);
    expect(await screen.findByText("Dana Whitfield")).toBeVisible();
    expect(screen.getByText("Only owners can change roles or remove members.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /More actions/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send invitation" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Settings" })).toBeVisible();
  });

  it("members can't open the members page", async () => {
    backend([priya("MEMBER"), dana("OWNER")]);
    renderApp(path);
    expect(await screen.findByText("Only owners and admins can open this page")).toBeVisible();
    expect(screen.queryByText("Dana Whitfield")).not.toBeInTheDocument();
  });

  it("viewers can't open the members page; settings shows them only their tokens", async () => {
    backend([priya("VIEWER"), dana("OWNER")]);
    renderApp(path);
    expect(await screen.findByText("Only owners and admins can open this page")).toBeVisible();
    expect(screen.queryByText("Dana Whitfield")).not.toBeInTheDocument();
    const nav = within(await screen.findByRole("navigation", { name: "Settings sections" }));
    expect(nav.getAllByRole("link").map((link) => link.textContent)).toEqual(["Access tokens"]);
  });
});

describe("leaving from the workspace menu", () => {
  it("a member leaves after confirming, and goes home", async () => {
    const user = userEvent.setup();
    const state = backend([priya("MEMBER"), dana("OWNER")]);
    const app = renderApp(`/w/${W}`);

    await user.click(await screen.findByRole("button", { name: /Workspace: Harbor Labs/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Leave Harbor Labs" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Leave Harbor Labs?" });
    await user.click(within(dialog).getByRole("button", { name: "Leave workspace" }));

    expect(await screen.findByText("You left Harbor Labs")).toBeVisible();
    expect(state.calls).toContainEqual({
      method: "DELETE",
      path: `members/${ME}`,
      body: undefined,
    });
    await waitFor(() => {
      expect(app.location().pathname).not.toContain(W);
    });
  });

  it("owners don't get it there: they leave from the members page", async () => {
    const user = userEvent.setup();
    backend([priya("OWNER"), dana("OWNER")]);
    renderApp(`/w/${W}`);
    await user.click(await screen.findByRole("button", { name: /Workspace: Harbor Labs/ }));
    expect(await screen.findByRole("menuitem", { name: /Create workspace/ })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /Leave/ })).not.toBeInTheDocument();
  });
});

describe("invitations", () => {
  it("sends an invitation, lists it, and offers the link once", async () => {
    const user = userEvent.setup();
    const state = backend([priya("ADMIN"), dana("OWNER")]);
    const app = renderApp(path);
    expect(await screen.findByText("No pending invitations.")).toBeVisible();

    await user.type(screen.getByLabelText("Email"), "  sam@example.com ");
    await user.click(screen.getByRole("combobox", { name: "Role" }));
    await user.click(await screen.findByRole("option", { name: "Viewer" }));
    await user.click(screen.getByRole("button", { name: "Send invitation" }));

    expect(await screen.findByText("Invitation sent to sam@example.com")).toBeVisible();
    expect(state.calls).toEqual([
      { method: "POST", path: "invitations", body: { email: "sam@example.com", role: "VIEWER" } },
    ]);
    const pending = await screen.findByRole("list", { name: "Pending invitations" });
    expect(within(pending).getByText("sam@example.com")).toBeVisible();
    expect(within(pending).getByText(/Invited by Priya Raman · expires in 6 days/)).toBeVisible();
    expect(screen.getByLabelText("Email")).toHaveValue("");
    // Ready for the next invitation.
    expect(screen.getByLabelText("Email")).toHaveFocus();

    // Neither the raw token nor the list's token hash is kept in a query or mutation.
    const cached = JSON.stringify([
      app.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state),
      app.queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state),
    ]);
    expect(cached).not.toContain("raw-invite-token");
    expect(cached).not.toContain("a-hash-the-app-must-not-keep");

    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await navigator.clipboard.readText()).toBe(
      `${window.location.origin}/invitations/raw-invite-token`,
    );
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(
      screen.queryByRole("button", { name: /Copy invite link|Copied/ }),
    ).not.toBeInTheDocument();
  });

  it("says when the address is a member already, or already has an invitation", async () => {
    const user = userEvent.setup();
    const state = backend([priya("ADMIN"), dana("OWNER")]);
    renderApp(path);
    const email = await screen.findByLabelText("Email");

    await user.type(email, "dana.whitfield@harborlabs.dev");
    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    expect(await screen.findByText("Already a member of this workspace.")).toBeVisible();
    expect(state.calls).toEqual([]);

    state.fail = () => problem(409, "INVITATION_ALREADY_PENDING");
    await user.clear(email);
    await user.type(email, "old@example.com");
    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    expect(await screen.findByText(/already has an invitation/)).toBeVisible();
    expect(email).toHaveFocus();

    // A member the loaded list didn't know about: the server's refusal lands on the field.
    state.fail = () => problem(409, "INVITEE_ALREADY_MEMBER");
    await user.clear(email);
    await user.type(email, "joined.meanwhile@example.com");
    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    expect(await screen.findByText("Already a member of this workspace.")).toBeVisible();
  });

  it("withdraws a pending invitation; one already used just leaves the list", async () => {
    const user = userEvent.setup();
    const state = backend(
      [priya("ADMIN"), dana("OWNER")],
      [
        { id: "0190c7e0-0000-7000-b000-000000000001", email: "kim@example.com", role: "MEMBER" },
        { id: "0190c7e0-0000-7000-b000-000000000002", email: "lee@example.com", role: "ADMIN" },
      ],
    );
    renderApp(path);

    await user.click(
      await screen.findByRole("button", { name: "Withdraw invitation to kim@example.com" }),
    );
    expect(await screen.findByText("Invitation to kim@example.com withdrawn")).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByText("kim@example.com")).not.toBeInTheDocument();
    });

    // Accepted in the meantime: the server no longer has it pending.
    state.invitations = [];
    state.fail = () => problem(404, "INVITATION_NOT_FOUND");
    await user.click(
      screen.getByRole("button", { name: "Withdraw invitation to lee@example.com" }),
    );
    expect(
      await screen.findByText("That invitation was already used or has expired"),
    ).toBeVisible();
    expect(await screen.findByText("No pending invitations.")).toBeVisible();
  });

  it("sends a pending invitation again; one already used just leaves the list", async () => {
    const user = userEvent.setup();
    const state = backend(
      [priya("ADMIN"), dana("OWNER")],
      [{ id: "0190c7e0-0000-7000-b000-000000000001", email: "kim@example.com", role: "MEMBER" }],
    );
    renderApp(path);

    await user.click(
      await screen.findByRole("button", { name: "Resend the invitation to kim@example.com" }),
    );
    expect(await screen.findByText("Invitation sent again to kim@example.com")).toBeVisible();
    expect(screen.getByText("The earlier link no longer works.")).toBeVisible();
    expect(screen.getByText("kim@example.com")).toBeVisible();

    state.invitations = [];
    state.fail = () => problem(404, "INVITATION_NOT_FOUND");
    await user.click(
      screen.getByRole("button", { name: "Resend the invitation to kim@example.com" }),
    );
    expect(await screen.findByText("That invitation was already used or withdrawn")).toBeVisible();
    expect(await screen.findByText("No pending invitations.")).toBeVisible();
  });
});
