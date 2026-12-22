import { PlusIcon } from "lucide-react";
import { useId, useState, type ComponentType, type ReactNode } from "react";

import { problemSentence } from "@/components/states/notify-problem";
import { StatusRail } from "@/components/status-rail";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { ApiProblem } from "@/lib/api/problem";
import type { Task } from "@/lib/api/responses";
import { cn } from "@/lib/utils";

import { useCreateTask } from "./api";
import { useSubtasks } from "./detail-api";
import { SectionError } from "./section-error";

export type TaskLinkComponent = ComponentType<{
  taskId: string;
  className?: string;
  children: ReactNode;
}>;

const ADD_MESSAGES: Partial<Record<string, string>> = {
  INVALID_PARENT_ISSUE_TYPE: "A subtask can't have subtasks of its own.",
  PARENT_TASK_NOT_FOUND: "This task isn't available any more.",
  PROJECT_ARCHIVED: "This project has been archived, so no tasks can be added to it.",
  VALIDATION_ERROR:
    "The subtask wasn't accepted. If the project has required custom fields, create it from the task list instead.",
};

/** The task's children, with progress, and a one-line way to add one. */
export function TaskSubtasks({
  workspaceId,
  task,
  projectKey,
  canEdit,
  TaskLink,
}: {
  workspaceId: string;
  task: Task;
  projectKey: string;
  canEdit: boolean;
  TaskLink: TaskLinkComponent;
}) {
  const subtasks = useSubtasks(workspaceId, task.id);
  const headingId = useId();
  const data = subtasks.data;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 id={headingId} className="text-sm font-semibold">
          Subtasks
        </h3>
        {data && data.progress.total > 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {data.progress.done} of {data.progress.total - data.progress.canceled} done
          </span>
        )}
      </div>
      {data && data.progress.total > 0 && (
        <div
          role="progressbar"
          aria-label="Subtasks done"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(data.progress.percentComplete)}
          className="h-1 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full bg-primary"
            style={{ width: `${String(Math.min(100, data.progress.percentComplete))}%` }}
          />
        </div>
      )}
      {subtasks.isError ? (
        <SectionError
          what="Subtasks"
          error={subtasks.error}
          onRetry={() => void subtasks.refetch()}
        />
      ) : !data ? (
        <Skeleton className="h-8 w-full" />
      ) : data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No subtasks.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {data.items.map((child) => (
            <li
              key={child.id}
              className={cn(
                "flex min-w-0 items-center gap-2 px-2 py-1.5 text-sm",
                child.status === "CANCELED" && "text-muted-foreground",
              )}
            >
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {projectKey}-{child.number}
              </span>
              <TaskLink
                taskId={child.id}
                className={cn(
                  "min-w-0 flex-1 truncate hover:underline",
                  child.status === "DONE" && "text-muted-foreground line-through",
                )}
              >
                {child.title}
              </TaskLink>
              <StatusRail
                status={child.status}
                className="shrink-0 sm:w-28"
                labelClassName="sr-only sm:not-sr-only"
              />
            </li>
          ))}
        </ul>
      )}
      {canEdit && <AddSubtask workspaceId={workspaceId} parent={task} />}
    </section>
  );
}

function AddSubtask({ workspaceId, parent }: { workspaceId: string; parent: Task }) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  // A fresh key per subtask added: a double Enter can't make two.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const inputId = useId();
  const create = useCreateTask(workspaceId, {
    onSuccess: () => {
      setTitle("");
      setError(null);
      setIdempotencyKey(crypto.randomUUID());
    },
    onError: (problem: ApiProblem) => {
      setError(ADD_MESSAGES[problem.code] ?? problemSentence(problem));
    },
  });

  return (
    <form
      noValidate
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        const text = title.trim();
        if (!text) {
          setError("Give the subtask a title");
          return;
        }
        if (create.isPending) return;
        create.mutate({
          idempotencyKey,
          values: {
            projectId: parent.projectId,
            parentTaskId: parent.id,
            title: text,
            issueType: "SUBTASK",
            status: "TODO",
            priority: parent.priority,
          },
        });
      }}
    >
      <label htmlFor={inputId} className="sr-only">
        New subtask title
      </label>
      <div className="flex gap-2">
        <Input
          id={inputId}
          placeholder="Add a subtask…"
          autoComplete="off"
          maxLength={255}
          value={title}
          aria-invalid={!!error}
          aria-describedby={error ? `${inputId}-error` : undefined}
          onChange={(event) => {
            setTitle(event.target.value);
            if (error) setError(null);
          }}
        />
        <Button type="submit" variant="outline" disabled={create.isPending}>
          {create.isPending ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <PlusIcon data-icon="inline-start" />
          )}
          Add
        </Button>
      </div>
      {error && (
        <p id={`${inputId}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
