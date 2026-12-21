import { useId } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { TaskActivity as Entry, WorkspaceMember } from "@/lib/api/responses";
import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";
import { PRIORITY_LABEL, STATUS_LABEL, TYPE_LABEL } from "@/lib/task-labels";

import { useActivity } from "./detail-api";
import { SectionError } from "./section-error";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function label<T extends string>(labels: Record<T, string>, value: string | null): string {
  return value && value in labels ? labels[value as T] : (value ?? "none");
}

function day(value: string | null): string {
  if (!value) return "none";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : dateOnly.format(d);
}

const hourFormat = new Intl.NumberFormat(undefined, { style: "unit", unit: "hour" });
/** "2.5 h" in the reader's locale; a value that isn't a number shows as stored. */
function hours(value: string): string {
  const n = Number(value);
  return Number.isFinite(n) ? hourFormat.format(n) : `${value} h`;
}

/** One history entry as a sentence. Unknown actions still read sensibly. */
function describeActivity(entry: Entry, nameOf: (userId: string | null) => string): string {
  const { oldValue: from, newValue: to } = entry;
  switch (entry.action) {
    case "TASK_CREATED":
      return "created the task";
    case "TITLE_UPDATED":
      return `renamed it to “${to ?? ""}”`;
    case "DESCRIPTION_UPDATED":
      return to ? "edited the description" : "cleared the description";
    case "STATUS_CHANGED":
      return `moved it from ${label<TaskStatus>(STATUS_LABEL, from)} to ${label<TaskStatus>(STATUS_LABEL, to)}`;
    case "PRIORITY_CHANGED":
      return `set priority to ${label<TaskPriority>(PRIORITY_LABEL, to)}`;
    case "ISSUE_TYPE_CHANGED":
      return `changed the type to ${label<IssueType>(TYPE_LABEL, to)}`;
    case "PARENT_UPDATED":
      return to ? "moved it under another task" : "removed its parent task";
    case "ASSIGNEE_UPDATED":
      return to ? `assigned it to ${nameOf(to)}` : "unassigned it";
    case "START_DATE_CHANGED":
      return `set the start date to ${day(to)}`;
    case "DUE_DATE_CHANGED":
      return to ? `set the due date to ${day(to)}` : "cleared the due date";
    case "ESTIMATE_UPDATED":
      return to ? `set the estimate to ${hours(to)}` : "cleared the estimate";
    case "LOGGED_HOURS_UPDATED":
      return `logged ${hours(to ?? "0")} in total`;
    case "USER_MENTIONED":
      return `mentioned ${nameOf(to)}`;
    default:
      return entry.fieldName ? `changed ${entry.fieldName}` : "updated the task";
  }
}

export function TaskActivity({
  workspaceId,
  taskId,
  members,
}: {
  workspaceId: string;
  taskId: string;
  members: WorkspaceMember[] | undefined;
}) {
  const activity = useActivity(workspaceId, taskId);
  const headingId = useId();
  const nameOf = (userId: string | null) =>
    !userId ? "Docket" : (members?.find((m) => m.userId === userId)?.fullName ?? "a former member");
  const entries = activity.data?.pages.flatMap((page) => page.items);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-semibold">
        Activity
      </h3>
      {activity.isError ? (
        <SectionError
          what="Activity"
          error={activity.error}
          onRetry={() => void activity.refetch()}
        />
      ) : !entries ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">No activity yet.</p>
      ) : (
        <ol className="flex flex-col gap-2 text-sm">
          {entries.map((entry) => (
            <li key={entry.id} className="flex min-w-0 flex-col">
              <span className="break-words">
                <span className="font-medium">{nameOf(entry.actorId)}</span>{" "}
                {describeActivity(entry, nameOf)}
              </span>
              <time dateTime={entry.createdAt} className="text-xs text-muted-foreground">
                {dateTime.format(new Date(entry.createdAt))}
              </time>
            </li>
          ))}
        </ol>
      )}
      {activity.hasNextPage && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          disabled={activity.isFetchingNextPage}
          onClick={() => void activity.fetchNextPage()}
        >
          {activity.isFetchingNextPage && <Spinner data-icon="inline-start" />}
          Show older
        </Button>
      )}
    </section>
  );
}
