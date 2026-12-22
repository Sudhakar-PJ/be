import type { Page, Route } from "@playwright/test";

/*
 * The whole API faked with page.route: a signed-in owner of one workspace with one project and
 * a task in every status. For browser checks that need no backend (the axe scan, looks at a
 * screen); nothing is written anywhere.
 */
const ME = "0190c7e0-0000-7000-8000-0000000000a1";
const DANA = "0190c7e0-0000-7000-8000-0000000000d1";
export const W = "0190c7e0-0000-7000-8000-0000000000w1";
export const P = "0190c7e0-0000-7000-8000-000000000001";
export const T = "0190c7e0-0000-7000-9000-000000000001";
const AT = "2026-12-01T10:00:00.000Z";
const page0 = { hasNextPage: false, endCursor: null };

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = () =>
  `${b64({ alg: "RS256" })}.${b64({ sub: ME, jti: String(Math.random()), exp: Math.floor(Date.now() / 1000) + 900 })}.sig`;

const me = {
  id: ME,
  email: "priya@harborlabs.dev",
  fullName: "Priya Raman",
  isVerified: true,
  timezone: "UTC",
  locale: "en",
  avatarUrl: null,
  createdAt: AT,
  hasPassword: true,
  mfaEnabled: false,
  backupCodesRemaining: null,
  pendingEmail: null,
};
const workspace = {
  id: W,
  name: "Harbor Labs",
  slug: "harbor-labs",
  avatarUrl: null,
  enforce2fa: false,
  ssoRequired: false,
  allowedSsoDomains: [],
  membersCanCreateTokens: true,
  createdAt: AT,
  updatedAt: AT,
};
const project = {
  id: P,
  name: "Platform API",
  key: "API",
  description: "The public REST API and its docs.",
  leadId: ME,
  status: "ACTIVE",
  visibility: "WORKSPACE",
  createdBy: ME,
  createdAt: AT,
  updatedAt: AT,
};
const STATUSES = ["BACKLOG", "TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "CANCELED"];
const tasks = STATUSES.map((status, i) => ({
  id: `0190c7e0-0000-7000-9000-00000000000${String(i + 1)}`,
  projectId: P,
  number: i + 1,
  title: [
    "Rate-limit the export route",
    "Document webhooks",
    "Fix login redirect",
    "Add trash paging",
    "Ship board view",
    "Old idea",
  ][i],
  description: i === 0 ? "Owners only; stream in batches." : null,
  status,
  priority: ["URGENT", "HIGH", "MEDIUM", "LOW", "MEDIUM", "LOW"][i],
  issueType: i === 2 ? "BUG" : "TASK",
  parentTaskId: null,
  assigneeId: i % 2 ? DANA : ME,
  createdBy: ME,
  customFieldValues: { environment: "staging" },
  startDate: null,
  dueDate: i === 0 ? "2026-12-24" : null,
  estimatedHours: i === 0 ? 4 : null,
  loggedHours: 0,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
}));
const member = (userId: string, fullName: string, role: string) => ({
  userId,
  email: `${fullName.toLowerCase().replace(/\s+/g, ".")}@harborlabs.dev`,
  fullName,
  role,
  createdAt: AT,
});

/** Answers every API call the app makes with plausible data. */
export async function fakeApi(page: Page, { signedIn }: { signedIn: boolean }) {
  await page.route("**/api/v1/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1", "");
    const method = request.method();
    const ok = (data: unknown, status = 200) =>
      route.fulfill({ status, json: { status: "success", data } });
    const problem = (status: number, code: string) =>
      route.fulfill({
        status,
        contentType: "application/problem+json",
        json: { type: "about:blank", title: code, status, code, correlationId: "c" },
      });

    if (path === "/auth/refresh") {
      return signedIn ? ok({ accessToken: jwt() }) : problem(401, "INVALID_REFRESH_TOKEN");
    }
    if (path.startsWith("/invitations/")) {
      return ok({
        invitation: {
          tenantName: "Harbor Labs",
          role: "MEMBER",
          inviterName: "Dana Whitfield",
          expiresAt: "2027-01-01T00:00:00.000Z",
        },
      });
    }
    if (path === "/auth/verify-email") return ok({});
    if (method !== "GET") return ok({});

    // Both SSO buttons, so the scan covers them on the sign-in and sign-up pages.
    if (path === "/auth/oidc") return ok({ providers: ["google", "microsoft"] });
    if (path === "/users/me") return ok({ user: me });
    if (path === "/users/me/sessions") {
      const session = (id: string, current: boolean, userAgent: string | null) => ({
        id,
        userAgent,
        ipAddress: "203.0.113.7",
        deviceName: null,
        lastActiveAt: AT,
        createdAt: AT,
        expiresAt: "2027-01-01T00:00:00.000Z",
        current,
      });
      return ok({
        sessions: [
          session("s1", true, "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36"),
          session("s2", false, null),
        ],
      });
    }
    if (path === "/users/me/security-events") {
      return ok({
        events: [
          {
            id: "e1",
            eventType: "auth.login_succeeded",
            ipAddress: "203.0.113.7",
            userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36",
            metadata: {},
            createdAt: AT,
          },
          {
            id: "e2",
            eventType: "auth.login_failed",
            ipAddress: "203.0.113.9",
            userAgent: null,
            metadata: {},
            createdAt: AT,
          },
        ],
        pageInfo: page0,
      });
    }
    if (path === "/tenants") return ok({ tenants: [{ ...workspace, role: "OWNER" }] });
    if (path === `/tenants/${W}`)
      return ok({ tenant: { ...workspace, memberCount: 2, projectCount: 1 } });
    if (path === `/tenants/${W}/members`) {
      return ok({
        members: [member(ME, "Priya Raman", "OWNER"), member(DANA, "Dana Whitfield", "MEMBER")],
      });
    }
    if (path === `/tenants/${W}/invitations`) {
      return ok({
        invitations: [
          {
            id: "i1",
            email: "sam@example.com",
            role: "VIEWER",
            invitedBy: ME,
            status: "PENDING",
            expiresAt: "2027-01-01T00:00:00.000Z",
            createdAt: AT,
          },
        ],
      });
    }
    if (path === `/tenants/${W}/audit-logs`) {
      return ok({
        items: [
          {
            id: "l1",
            seq: 2,
            action: "member.role_changed",
            actorType: "user",
            actor: { id: ME, fullName: "Priya Raman", email: "priya@example.com" },
            resourceType: "member",
            resourceId: DANA,
            payload: { from: "ADMIN", to: "MEMBER" },
            ipAddress: null,
            createdAt: AT,
          },
          {
            id: "l2",
            seq: 1,
            action: "pat.created",
            actorType: "pat",
            actor: { id: DANA, fullName: "Dana Whitfield", email: "dana@example.com" },
            resourceType: "pat",
            resourceId: "k1",
            payload: { name: "Nightly sync" },
            ipAddress: null,
            createdAt: AT,
          },
        ],
        pageInfo: { hasNextPage: true, endCursor: "c1" },
      });
    }
    if (path === "/projects") return ok({ projects: [project], pageInfo: page0 });
    if (path === `/projects/${P}`) return ok({ project });
    if (path === `/projects/${P}/members`) {
      return ok({
        members: [member(ME, "Priya Raman", "LEAD"), member(DANA, "Dana Whitfield", "CONTRIBUTOR")],
      });
    }
    if (path === "/custom-fields") {
      return ok({
        customFields: [
          {
            id: "f1",
            projectId: null,
            name: "Environment",
            fieldKey: "environment",
            fieldType: "DROPDOWN",
            options: ["staging", "production"],
            isRequired: false,
            createdAt: AT,
          },
        ],
      });
    }
    if (path === "/tasks") return ok({ items: tasks, pageInfo: page0 });
    if (path === "/tasks/board") {
      return ok({
        columns: STATUSES.map((status) => {
          const items = tasks.filter((t) => t.status === status);
          return { status, items, pageInfo: { ...page0, total: items.length } };
        }),
      });
    }
    if (path === `/tasks/${T}`) return ok({ task: tasks[0] });
    if (path.endsWith("/subtasks")) {
      return ok({
        parentId: T,
        progress: { total: 0, done: 0, canceled: 0, percentComplete: 0 },
        items: [],
      });
    }
    if (path.endsWith("/relations")) return ok({ relations: [] });
    if (path.endsWith("/activity")) {
      return ok({
        items: [
          {
            id: "a1",
            actorId: ME,
            action: "task.updated",
            fieldName: "status",
            oldValue: "TODO",
            newValue: "BACKLOG",
            metadata: {},
            createdAt: AT,
          },
        ],
        pageInfo: page0,
      });
    }
    if (path === "/pats") {
      return ok({
        pats: [
          {
            id: "k1",
            userId: DANA,
            name: "Nightly sync",
            tokenPreview: "pat_live_ab12...",
            scopes: ["tasks:write"],
            expiresAt: null,
            lastUsedAt: null,
            revokedAt: null,
            createdAt: AT,
          },
        ],
        pageInfo: page0,
      });
    }
    if (path === "/webhooks") {
      return ok({
        subscriptions: [
          {
            id: "h1",
            createdBy: ME,
            url: "https://hooks.example.com/docket",
            events: ["*"],
            isActive: true,
            consecutiveFailures: 3,
            createdAt: AT,
            updatedAt: AT,
          },
        ],
        pageInfo: page0,
      });
    }
    if (path === "/trash") {
      return ok({
        items: [
          {
            id: "x1",
            entityType: "TASK",
            title: "Old spike",
            projectId: P,
            projectKey: "API",
            projectName: "Platform API",
            taskNumber: 9,
            parentTaskId: null,
            parentTaskNumber: null,
            parentTaskTitle: null,
            deletedAt: AT,
            expiresAt: "2026-12-31T10:00:00.000Z",
          },
        ],
        pageInfo: page0,
      });
    }
    return problem(404, "NOT_FOUND");
  });
}
