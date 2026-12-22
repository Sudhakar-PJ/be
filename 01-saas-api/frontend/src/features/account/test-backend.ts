import { http, HttpResponse } from "msw";
import { expect } from "vitest";

import type { UserProfile } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { userProfile } from "@/test/fixtures/user";
import { workspaceRow } from "@/test/fixtures/workspace";
import { tokenResponse } from "@/test/handlers/auth";
import type { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import type { AccountSession } from "./schemas";

/*
 * The account endpoints of phase 2 (sessions, two-step verification, email change), faked
 * with state. Every write is recorded with its body; `refuse[path]` answers instead, once
 * per call while set.
 */

export const TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
export const FIRST_CODE = "a1b2c3d4e5";
export const BACKUP_CODES = [FIRST_CODE, "f6g7h8i9j0", "k1l2m3n4o5", "p6q7r8s9t0"];

export interface Call {
  path: string;
  body?: unknown;
}

export interface AccountBackend {
  me: UserProfile;
  sessions: AccountSession[];
  calls: Call[];
  refuse: Record<string, Response | undefined>;
  /** Access tokens handed out by /auth/refresh. */
  refreshes: number;
}

let serial = 0;
export function accountSession(overrides: Partial<AccountSession> = {}): AccountSession {
  serial += 1;
  return {
    id: `0190c7e0-0000-7000-f000-${String(serial).padStart(12, "0")}`,
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ipAddress: "203.0.113.7",
    deviceName: null,
    lastActiveAt: "2026-12-22T09:30:00.000Z",
    createdAt: "2026-12-20T09:30:00.000Z",
    expiresAt: "2027-01-20T09:30:00.000Z",
    current: false,
    ...overrides,
  };
}

export function accountBackend({
  me = userProfile(),
  sessions = [] as AccountSession[],
} = {}): AccountBackend {
  const state: AccountBackend = { me, sessions, calls: [], refuse: {}, refreshes: 0 };
  const ok = (data: unknown, status = 200) =>
    HttpResponse.json({ status: "success", data }, { status });
  const record = async (request: Request, path: string) => {
    const body: unknown = await request
      .clone()
      .json()
      .catch(() => undefined);
    state.calls.push({ path, body });
    return state.refuse[path];
  };
  server.use(
    http.post("*/api/v1/auth/refresh", () => {
      state.refreshes += 1;
      return tokenResponse(makeJwt());
    }),
    http.post("*/api/v1/auth/logout", async ({ request }) => {
      await record(request, "logout");
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("*/api/v1/users/me", () => ok({ user: state.me })),
    http.get("*/api/v1/tenants", () => ok({ tenants: [workspaceRow()] })),
    http.get("*/api/v1/users/me/sessions", () => ok({ sessions: state.sessions })),
    http.delete("*/api/v1/users/me/sessions/other", async ({ request }) => {
      const refused = await record(request, "sessions/other");
      if (refused) return refused;
      const before = state.sessions.length;
      state.sessions = state.sessions.filter((s) => s.current);
      return ok({ revokedCount: before - state.sessions.length });
    }),
    http.delete("*/api/v1/users/me/sessions/:id", async ({ request, params }) => {
      const refused = await record(request, `sessions/${String(params.id)}`);
      if (refused) return refused;
      state.sessions = state.sessions.filter((s) => s.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("*/api/v1/auth/mfa/totp/setup", async ({ request }) => {
      const refused = await record(request, "mfa/setup");
      return (
        refused ??
        ok({
          secret: TOTP_SECRET,
          otpauthUri: `otpauth://totp/Docket:priya%40harborlabs.dev?secret=${TOTP_SECRET}&issuer=Docket`,
        })
      );
    }),
    http.post("*/api/v1/auth/mfa/totp/enable", async ({ request }) => {
      const refused = await record(request, "mfa/enable");
      if (refused) return refused;
      state.me = { ...state.me, mfaEnabled: true, backupCodesRemaining: 0 };
      return HttpResponse.json({ status: "success", message: "TOTP MFA enabled successfully." });
    }),
    http.post("*/api/v1/auth/mfa/totp/disable", async ({ request }) => {
      const refused = await record(request, "mfa/disable");
      if (refused) return refused;
      state.me = { ...state.me, mfaEnabled: false, backupCodesRemaining: null };
      return HttpResponse.json({ status: "success", message: "TOTP MFA disabled successfully." });
    }),
    http.post("*/api/v1/auth/mfa/backup-codes/generate", async ({ request }) => {
      const refused = await record(request, "mfa/codes");
      if (refused) return refused;
      state.me = { ...state.me, backupCodesRemaining: BACKUP_CODES.length };
      return ok({ backupCodes: BACKUP_CODES });
    }),
    http.post("*/api/v1/users/me/email", async ({ request }) => {
      const refused = await record(request, "email");
      if (refused) return refused;
      const { newEmail } = (await request.json()) as { newEmail: string };
      state.me = { ...state.me, pendingEmail: newEmail };
      return ok({ pendingEmail: newEmail }, 202);
    }),
    http.post("*/api/v1/auth/email-change/confirm", async ({ request }) => {
      const refused = await record(request, "email/confirm");
      if (!refused && state.me.pendingEmail) {
        state.me = { ...state.me, email: state.me.pendingEmail, pendingEmail: null };
      }
      return (
        refused ??
        HttpResponse.json({
          status: "success",
          message: "Email address changed. Sign in with the new address from now on.",
        })
      );
    }),
  );
  return state;
}

/** Nothing cached (queries or mutations, results or variables) holds any of `secrets`. */
export function expectNotCached(app: ReturnType<typeof renderApp>, ...secrets: string[]) {
  const queries = app.queryClient
    .getQueryCache()
    .getAll()
    .map((q) => q.state);
  const mutations = app.queryClient
    .getMutationCache()
    .getAll()
    .map((m) => m.state);
  const cached = JSON.stringify({ queries, mutations });
  for (const secret of secrets) expect(cached).not.toContain(secret);
}
