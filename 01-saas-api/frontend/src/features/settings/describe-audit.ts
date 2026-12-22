import { ROLE_LABEL } from "@/features/workspaces/permissions";
import { WORKSPACE_ROLES, type WorkspaceRole } from "@/lib/api/responses";

import type { AuditLogEntry } from "./audit-schema";

export interface AuditDescription {
  /** What happened, as a sentence without its subject ("Created task “Fix sign-in”"). */
  summary: string;
  /** A second line when the entry holds more (what changed, a role). */
  detail?: string | undefined;
}

/** A member's name from their user id, when they're still in the workspace. */
export type NameOf = (userId: string) => string | undefined;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function roleLabel(value: unknown): string | undefined {
  return WORKSPACE_ROLES.includes(value as WorkspaceRole)
    ? ROLE_LABEL[value as WorkspaceRole]
    : undefined;
}

const quoted = (value: string) => `“${value}”`;

/**
 * A task or project as the newer entries name it: key and title/name (`WEB-7 “Fix login”`),
 * either alone, or undefined for older entries that recorded neither.
 */
function named(key: unknown, title: unknown): string | undefined {
  const k = text(key);
  const t = text(title);
  return k && t ? `${k} ${quoted(t)}` : (k ?? (t ? quoted(t) : undefined));
}

/** Words for the task fields an edit names, in the order a person reads a task. */
const TASK_FIELDS: Record<string, string> = {
  title: "title",
  description: "description",
  status: "status",
  priority: "priority",
  issueType: "type",
  assigneeId: "assignee",
  dueDate: "due date",
  parentId: "parent",
  customFieldValues: "custom fields",
  boardPlacement: "board position",
};

function list(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function changedTaskFields(payload: Record<string, unknown>): string | undefined {
  const words = Object.entries(TASK_FIELDS)
    .filter(([key]) => key in payload)
    .map(([, word]) => word);
  return words.length ? `Changed the ${list(words)}` : undefined;
}

const POLICY_WORDS = {
  enforce2fa: ["Two-step verification required", "Two-step verification no longer required"],
  ssoRequired: ["Single sign-on required", "Single sign-on no longer required"],
  membersCanCreateTokens: [
    "Members can create access tokens",
    "Members can no longer create access tokens",
  ],
} as const;

function policyChanges(payload: Record<string, unknown>): string | undefined {
  const before = record(payload.before);
  const after = record(payload.after);
  const lines: string[] = [];
  for (const key of Object.keys(POLICY_WORDS) as (keyof typeof POLICY_WORDS)[]) {
    if (typeof after[key] === "boolean" && after[key] !== before[key]) {
      lines.push(POLICY_WORDS[key][after[key] ? 0 : 1]);
    }
  }
  const domainsBefore = Array.isArray(before.allowedSsoDomains) ? before.allowedSsoDomains : [];
  const domainsAfter = Array.isArray(after.allowedSsoDomains) ? after.allowedSsoDomains : [];
  if (domainsBefore.join(",") !== domainsAfter.join(",")) {
    lines.push(
      domainsAfter.length
        ? `Sign-in domains: ${domainsAfter.filter((d) => typeof d === "string").join(", ")}`
        : "Any sign-in domain allowed",
    );
  }
  return lines.length ? lines.join(". ") : undefined;
}

/** `“Website” (WEB)` from a project entry's projectName/projectKey, when it has them. */
function projectName(p: Record<string, unknown>): string | undefined {
  const name = text(p.projectName);
  const key = text(p.projectKey);
  return name && key ? `${quoted(name)} (${key})` : name ? quoted(name) : key;
}

/**
 * One audit entry in words. The payloads differ by action and older entries may lack fields,
 * so every read is defensive; an action this list doesn't know shows as it comes.
 */
export function describeAudit(entry: AuditLogEntry, nameOf: NameOf): AuditDescription {
  const p = entry.payload;
  const updates = record(p.updates);
  const member = (id: unknown) => (typeof id === "string" ? nameOf(id) : undefined);
  const subject = member(entry.resourceId);

  switch (entry.action) {
    case "task.created": {
      const title = text(p.title);
      return { summary: title ? `Created task ${quoted(title)}` : "Created a task" };
    }
    case "task.updated": {
      const title = text(p.title);
      return {
        summary: title ? `Edited task ${quoted(title)}` : "Edited a task",
        detail: changedTaskFields(p),
      };
    }
    case "task.deleted": {
      const task = named(p.taskKey, p.title);
      return { summary: task ? `Moved task ${task} to the trash` : "Moved a task to the trash" };
    }
    case "task.restored": {
      const task = named(p.taskKey, p.title);
      return {
        summary: task ? `Restored task ${task} from the trash` : "Restored a task from the trash",
      };
    }
    case "task.relation_added":
    case "task.relation_removed": {
      const task = text(p.taskKey);
      const other = named(p.otherTaskKey, p.otherTitle);
      const added = entry.action === "task.relation_added";
      if (task && other) {
        return {
          summary: added ? `Linked ${task} to ${other}` : `Unlinked ${task} from ${other}`,
        };
      }
      return { summary: added ? "Linked two tasks" : "Removed a link between two tasks" };
    }

    case "project.created": {
      const name = text(p.name);
      const key = text(p.key);
      return {
        summary: name ? `Created project ${quoted(name)}` : "Created a project",
        detail: key ? `Key ${key}` : undefined,
      };
    }
    case "project.updated": {
      const name = text(updates.name);
      return { summary: name ? `Renamed a project to ${quoted(name)}` : "Edited a project" };
    }
    case "project.deleted": {
      const project = projectName(p);
      return {
        summary: project ? `Moved project ${project} to the trash` : "Moved a project to the trash",
      };
    }
    case "project.restored": {
      const key = text(p.key);
      return {
        summary: "Restored a project from the trash",
        detail:
          key && text(p.previousKey) ? `Its old key was taken, so it's now ${key}` : undefined,
      };
    }
    case "project.archived": {
      const project = projectName(p);
      return { summary: project ? `Archived project ${project}` : "Archived a project" };
    }
    case "project.unarchived": {
      const project = projectName(p);
      return {
        summary: project
          ? `Brought project ${project} back from the archive`
          : "Brought a project back from the archive",
      };
    }
    case "project.member_added": {
      const who = member(p.userId);
      return { summary: who ? `Added ${who} to a project` : "Added someone to a project" };
    }
    case "project.member_removed": {
      const who = member(p.userId);
      return { summary: who ? `Removed ${who} from a project` : "Removed someone from a project" };
    }

    case "member.joined": {
      const role = roleLabel(p.role);
      return {
        summary: "Joined the workspace",
        detail: role ? `As ${role.toLowerCase()}` : undefined,
      };
    }
    case "member.left":
      return { summary: "Left the workspace" };
    case "member.removed":
      return { summary: subject ? `Removed ${subject} from the workspace` : "Removed a member" };
    case "member.role_changed": {
      const from = roleLabel(p.from);
      const to = roleLabel(p.to);
      return {
        summary: subject ? `Changed ${subject}'s role` : "Changed a member's role",
        detail: from && to ? `From ${from.toLowerCase()} to ${to.toLowerCase()}` : undefined,
      };
    }

    case "invitation.created": {
      const role = roleLabel(p.role);
      return { summary: role ? `Invited someone as ${role.toLowerCase()}` : "Invited someone" };
    }
    case "invitation.resent":
      return { summary: "Sent an invitation again" };
    case "invitation.revoked":
      return { summary: "Withdrew an invitation" };
    case "invitation.accepted_existing_member":
      return { summary: "Accepted an invitation while already a member" };

    case "custom_field.created": {
      const key = text(p.fieldKey);
      return { summary: key ? `Created custom field ${key}` : "Created a custom field" };
    }
    case "custom_field.updated": {
      const key = text(p.fieldKey);
      const changed = Array.isArray(p.changed)
        ? p.changed.flatMap((c) =>
            c === "name"
              ? ["name"]
              : c === "options"
                ? ["options"]
                : c === "isRequired"
                  ? ["whether it's required"]
                  : [],
          )
        : [];
      return {
        summary: key ? `Edited custom field ${key}` : "Edited a custom field",
        detail: changed.length ? `Changed the ${list(changed)}` : undefined,
      };
    }
    case "custom_field.deleted": {
      const name = text(p.fieldName);
      const key = text(p.fieldKey);
      return {
        summary: name
          ? `Deleted custom field ${quoted(name)}`
          : key
            ? `Deleted custom field ${key}`
            : "Deleted a custom field",
        detail: name && key ? `Key ${key}` : undefined,
      };
    }

    case "pat.created": {
      const name = text(p.name);
      return { summary: name ? `Created access token ${quoted(name)}` : "Created an access token" };
    }
    case "pat.revoked": {
      const owner = member(p.ownerId);
      const name = text(p.tokenName);
      const token = name ? `access token ${quoted(name)}` : "an access token";
      return {
        summary:
          owner && p.ownerId !== entry.actor?.id
            ? `Revoked ${token} of ${owner}`
            : `Revoked ${token}`,
      };
    }

    case "webhook.created": {
      const url = text(p.url);
      return { summary: "Added a webhook", detail: url };
    }
    case "webhook.updated":
      return { summary: "Edited a webhook", detail: text(updates.url) };
    case "webhook.deleted":
      return { summary: "Deleted a webhook", detail: text(p.url) };
    case "webhook.secret_rotated":
      return { summary: "Replaced a webhook's signing secret" };

    case "workspace.created":
      return { summary: "Created the workspace" };
    case "workspace.updated": {
      const name = text(updates.name);
      return {
        summary: name ? `Renamed the workspace to ${quoted(name)}` : "Edited the workspace",
      };
    }
    case "workspace.ownership_transferred": {
      const to = member(p.to);
      return { summary: to ? `Made ${to} the owner` : "Handed over ownership" };
    }
    case "workspace.security_policy_updated":
      return { summary: "Changed the security policies", detail: policyChanges(p) };

    default:
      return { summary: `Did ${quoted(entry.action)}` };
  }
}

/** Who did it. A token acts for the person who made it; system entries have no person. */
export function describeActor(entry: AuditLogEntry): string {
  if (entry.actorType === "system") return "Docket";
  return entry.actor?.fullName ?? "A former member";
}
