import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { CustomField, Project, Task, WorkspaceMember } from "@/lib/api/responses";
import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";
import { PRIORITY_LABEL, STATUS_LABEL, TYPE_LABEL } from "@/lib/task-labels";

import { getField, resolve, type Merge, type MergeField, type TaskValues } from "./task-form";
import { TaskName } from "./task-name";

export interface Conflict {
  /** The task as the server holds it now. */
  latest: Task;
  latestValues: TaskValues;
  /** The form as the user left it. */
  mine: TaskValues;
  merge: Merge;
}

const FIELD_LABEL: Record<string, string> = {
  title: "Title",
  description: "Description",
  status: "Status",
  priority: "Priority",
  issueType: "Type",
  assigneeId: "Assignee",
  parentTaskId: "Parent task",
  dueDate: "Due",
  estimate: "Estimate",
  logged: "Logged",
};

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/**
 * Someone else saved the task first. Nothing was overwritten: this shows what each side
 * changed, keeps the changes only one side made, and asks about the fields both changed.
 */
export function ConflictView({
  conflict,
  project,
  fields,
  members,
  workspaceId,
  onKeepTheirs,
  onUseMerged,
}: {
  conflict: Conflict;
  project: Project;
  fields: readonly CustomField[];
  members: WorkspaceMember[] | undefined;
  workspaceId: string;
  onKeepTheirs: () => void;
  onUseMerged: (values: TaskValues) => void;
}) {
  const { merge, mine, latestValues } = conflict;
  const [choices, setChoices] = useState<Partial<Record<MergeField, "mine" | "theirs">>>({});
  const headingId = useId();
  // The form the user was saving from is gone: start them at this view's heading.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  const nothingToSave = merge.conflicts.length === 0 && merge.mine.length === 0;

  const labelOf = (field: MergeField) =>
    field.startsWith("custom.")
      ? (fields.find((f) => `custom.${f.fieldKey}` === field)?.name ?? field.slice(7))
      : (FIELD_LABEL[field] ?? field);

  const show = (field: MergeField, values: TaskValues): ReactNode => {
    const value = getField(values, field);
    const empty =
      value === null ||
      value === undefined ||
      value === "" ||
      (Array.isArray(value) && !value.length);
    if (empty) return <span className="text-muted-foreground">None</span>;
    switch (field) {
      case "status":
        return STATUS_LABEL[value as TaskStatus];
      case "priority":
        return PRIORITY_LABEL[value as TaskPriority];
      case "issueType":
        return TYPE_LABEL[value as IssueType];
      case "assigneeId":
        return members?.find((m) => m.userId === value)?.fullName ?? "A former member";
      case "parentTaskId":
        return (
          <TaskName workspaceId={workspaceId} taskId={value as string} projectKey={project.key} />
        );
      case "dueDate":
        return dateOnly.format(new Date(`${asText(value)}T12:00:00`));
      case "estimate":
      case "logged":
        return `${asText(value)} h`;
      case "description": {
        const text = asText(value);
        return text.length > 200 ? `${text.slice(0, 200)}…` : text;
      }
      default:
        return Array.isArray(value) ? value.join(", ") : asText(value);
    }
  };

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-md border border-warning/40 bg-warning-subtle/40 p-4"
    >
      <div className="flex flex-col gap-1">
        <h3
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="rounded-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          Someone else saved this task first
        </h3>
        <p className="text-sm text-muted-foreground">
          Nothing was overwritten.{" "}
          {nothingToSave
            ? "Their version already has everything you changed."
            : "Their changes stay. Choose what happens to yours."}
        </p>
      </div>

      {merge.conflicts.length > 0 && (
        <div className="flex flex-col gap-3">
          <h4 className="text-sm font-medium">You both changed</h4>
          {merge.conflicts.map((field) => (
            <fieldset key={field} className="flex min-w-0 flex-col gap-1.5">
              <legend className="mb-1 text-sm text-muted-foreground">{labelOf(field)}</legend>
              {(["mine", "theirs"] as const).map((side) => (
                <label
                  key={side}
                  className="flex min-w-0 cursor-pointer items-start gap-2 rounded-md border bg-background px-3 py-2 text-sm has-checked:border-primary has-focus-visible:ring-3 has-focus-visible:ring-ring"
                >
                  <input
                    type="radio"
                    name={`conflict-${field}`}
                    value={side}
                    className="mt-0.5 accent-primary"
                    checked={(choices[field] ?? "mine") === side}
                    onChange={() => {
                      setChoices((prev) => ({ ...prev, [field]: side }));
                    }}
                  />
                  <span className="min-w-0 flex-1 break-words">
                    <span className="block text-xs text-muted-foreground">
                      {side === "mine" ? "Yours" : "Theirs"}
                    </span>
                    {show(field, side === "mine" ? mine : latestValues)}
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
        </div>
      )}

      <ChangeList
        title="Your other changes, kept"
        items={merge.mine}
        labelOf={labelOf}
        render={(field) => show(field, mine)}
      />
      <ChangeList
        title="Their changes, kept"
        items={merge.theirs}
        labelOf={labelOf}
        render={(field) => show(field, latestValues)}
      />

      <div className="flex flex-wrap justify-end gap-2">
        {nothingToSave ? (
          <Button type="button" onClick={onKeepTheirs}>
            Show the latest version
          </Button>
        ) : (
          <>
            <Button type="button" variant="outline" onClick={onKeepTheirs}>
              Discard my changes
            </Button>
            <Button
              type="button"
              onClick={() => {
                onUseMerged(resolve(merge, mine, choices));
              }}
            >
              Save with my changes
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

function ChangeList({
  title,
  items,
  labelOf,
  render,
}: {
  title: string;
  items: MergeField[];
  labelOf: (field: MergeField) => string;
  render: (field: MergeField) => ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-sm font-medium">{title}</h4>
      <dl className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        {items.map((field) => (
          <div key={field} className="contents">
            <dt className="truncate text-muted-foreground">{labelOf(field)}</dt>
            <dd className="min-w-0 break-words">{render(field)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
