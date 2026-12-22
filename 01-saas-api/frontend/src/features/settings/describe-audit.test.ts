import { describe, expect, it } from "vitest";

import type { AuditLogEntry } from "./audit-schema";
import { describeActor, describeAudit } from "./describe-audit";
import { parseDomains } from "./domains";

function entry(overrides: Partial<AuditLogEntry>): AuditLogEntry {
  return {
    id: "e1",
    seq: 1,
    action: "task.created",
    actorType: "user",
    actor: { id: "u1", fullName: "Priya Raman", email: "priya@example.com" },
    resourceType: "task",
    resourceId: null,
    payload: {},
    ipAddress: null,
    createdAt: "2026-12-20T10:00:00.000Z",
    ...overrides,
  };
}

const names = new Map([["u2", "Sam Okafor"]]);
const nameOf = (id: string) => names.get(id);

describe("describeAudit", () => {
  it.each([
    [
      { action: "task.updated", payload: { status: "DONE", assigneeId: null, version: 3 } },
      "Edited a task",
      "Changed the status and assignee",
    ],
    [
      { action: "project.created", payload: { name: "Platform", key: "API" } },
      "Created project “Platform”",
      "Key API",
    ],
    [
      { action: "project.restored", payload: { previousKey: "API", key: "API2" } },
      "Restored a project from the trash",
      "Its old key was taken, so it's now API2",
    ],
    [
      { action: "member.removed", resourceId: "u2" },
      "Removed Sam Okafor from the workspace",
      undefined,
    ],
    [{ action: "member.removed", resourceId: "gone" }, "Removed a member", undefined],
    [
      { action: "workspace.ownership_transferred", payload: { from: "u1", to: "u2" } },
      "Made Sam Okafor the owner",
      undefined,
    ],
    [
      { action: "workspace.updated", payload: { updates: { name: "Harbor EU" } } },
      "Renamed the workspace to “Harbor EU”",
      undefined,
    ],
    [
      {
        action: "custom_field.updated",
        payload: { fieldKey: "env", changed: ["name", "isRequired"] },
      },
      "Edited custom field env",
      "Changed the name and whether it's required",
    ],
    [
      { action: "invitation.created", payload: { role: "VIEWER" } },
      "Invited someone as viewer",
      undefined,
    ],
    [
      { action: "webhook.created", payload: { url: "https://example.com/hook" } },
      "Added a webhook",
      "https://example.com/hook",
    ],
    // Names recorded since 2026-12-22.
    [
      { action: "task.deleted", payload: { taskKey: "WEB-7", title: "Fix login" } },
      "Moved task WEB-7 “Fix login” to the trash",
      undefined,
    ],
    [
      { action: "task.restored", payload: { taskKey: "WEB-7", title: "Fix login" } },
      "Restored task WEB-7 “Fix login” from the trash",
      undefined,
    ],
    [
      {
        action: "task.relation_added",
        payload: { taskKey: "WEB-7", otherTaskKey: "WEB-9", otherTitle: "Ship it" },
      },
      "Linked WEB-7 to WEB-9 “Ship it”",
      undefined,
    ],
    [
      {
        action: "task.relation_removed",
        payload: { taskKey: "WEB-7", otherTaskKey: "WEB-9", otherTitle: "Ship it" },
      },
      "Unlinked WEB-7 from WEB-9 “Ship it”",
      undefined,
    ],
    [
      { action: "project.deleted", payload: { projectName: "Website", projectKey: "WEB" } },
      "Moved project “Website” (WEB) to the trash",
      undefined,
    ],
    [
      { action: "project.archived", payload: { projectName: "Website", projectKey: "WEB" } },
      "Archived project “Website” (WEB)",
      undefined,
    ],
    [
      { action: "project.unarchived", payload: { projectName: "Website" } },
      "Brought project “Website” back from the archive",
      undefined,
    ],
    [
      { action: "custom_field.deleted", payload: { fieldName: "Sprint goal", fieldKey: "goal" } },
      "Deleted custom field “Sprint goal”",
      "Key goal",
    ],
    [
      { action: "pat.revoked", payload: { tokenName: "CI", ownerId: "u2" } },
      "Revoked access token “CI” of Sam Okafor",
      undefined,
    ],
    [
      { action: "pat.revoked", payload: { tokenName: "CI", ownerId: "u1" } },
      "Revoked access token “CI”",
      undefined,
    ],
    [
      { action: "webhook.deleted", payload: { url: "https://example.com/hook" } },
      "Deleted a webhook",
      "https://example.com/hook",
    ],
    // Older entries without the names keep the plain words.
    [{ action: "task.deleted", payload: {} }, "Moved a task to the trash", undefined],
    [
      { action: "task.restored", payload: { title: "" } },
      "Restored a task from the trash",
      undefined,
    ],
    [
      { action: "task.relation_added", payload: { taskKey: "WEB-7" } },
      "Linked two tasks",
      undefined,
    ],
    [{ action: "task.relation_removed" }, "Removed a link between two tasks", undefined],
    [{ action: "project.deleted" }, "Moved a project to the trash", undefined],
    [{ action: "project.archived" }, "Archived a project", undefined],
    [{ action: "project.unarchived" }, "Brought a project back from the archive", undefined],
    [{ action: "custom_field.deleted" }, "Deleted a custom field", undefined],
    [
      { action: "custom_field.deleted", payload: { fieldKey: "goal" } },
      "Deleted custom field goal",
      undefined,
    ],
    [
      { action: "pat.revoked", payload: { ownerId: "u2" } },
      "Revoked an access token of Sam Okafor",
      undefined,
    ],
    [{ action: "webhook.deleted" }, "Deleted a webhook", undefined],
    // Missing or odd payloads fall back to plain words.
    [
      { action: "member.role_changed", payload: { from: 1, to: null } },
      "Changed a member's role",
      undefined,
    ],
    [{ action: "task.created", payload: { title: 42 } }, "Created a task", undefined],
  ] as const)("%o", (overrides, summary, detail) => {
    expect(describeAudit(entry(overrides as Partial<AuditLogEntry>), nameOf)).toEqual({
      summary,
      detail,
    });
  });

  it("lists each security policy that changed", () => {
    const { detail } = describeAudit(
      entry({
        action: "workspace.security_policy_updated",
        payload: {
          before: {
            enforce2fa: true,
            ssoRequired: false,
            membersCanCreateTokens: true,
            allowedSsoDomains: [],
          },
          after: {
            enforce2fa: false,
            ssoRequired: true,
            membersCanCreateTokens: false,
            allowedSsoDomains: ["acme.com"],
          },
        },
      }),
      nameOf,
    );
    expect(detail).toBe(
      "Two-step verification no longer required. Single sign-on required. Members can no longer create access tokens. Sign-in domains: acme.com",
    );
  });
});

describe("describeActor", () => {
  it("names the person, a former member, or the system", () => {
    expect(describeActor(entry({}))).toBe("Priya Raman");
    expect(describeActor(entry({ actor: null }))).toBe("A former member");
    expect(describeActor(entry({ actorType: "system", actor: null }))).toBe("Docket");
  });
});

describe("parseDomains", () => {
  it("splits on commas and spaces, lowercases and drops repeats", () => {
    expect(parseDomains(" Acme.com,acme.co.uk\n acme.com ,, ")).toEqual(["acme.com", "acme.co.uk"]);
    expect(parseDomains("")).toEqual([]);
  });
});
