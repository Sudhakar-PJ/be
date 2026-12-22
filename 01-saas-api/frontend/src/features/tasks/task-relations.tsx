import { Link } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { notifyProblem, problemSentence } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiProblem, type ApiProblem } from "@/lib/api/problem";
import type { RelationType, Task, TaskRelation } from "@/lib/api/responses";

import { useAddRelation, useRelations, useRemoveRelation, useTask } from "./detail-api";
import type { ListedRelation } from "./schemas";
import { TaskPicker } from "./task-picker";
import type { TaskLinkComponent } from "./task-subtasks";
import { SectionError } from "./section-error";

/** How a relation reads from this task's side. Stored one way; listed from either end. */
function relationLabel(relation: TaskRelation, taskId: string): string {
  const outgoing = relation.sourceTaskId === taskId;
  switch (relation.relationType) {
    case "BLOCKS":
      return outgoing ? "Blocks" : "Blocked by";
    case "BLOCKED_BY":
      return outgoing ? "Blocked by" : "Blocks";
    case "RELATES_TO":
      return "Relates to";
    case "DUPLICATES":
      return outgoing ? "Duplicates" : "Duplicated by";
  }
}

const ADD_TYPES: [RelationType, string][] = [
  ["BLOCKS", "Blocks"],
  ["BLOCKED_BY", "Is blocked by"],
  ["RELATES_TO", "Relates to"],
  ["DUPLICATES", "Duplicates"],
];

const ADD_MESSAGES: Partial<Record<string, string>> = {
  CIRCULAR_DEPENDENCY_DETECTED:
    "That would make a loop of blocking tasks, so nothing could ever start. Choose another task.",
  RESOURCE_CONFLICT: "These tasks are already linked that way.",
  TASK_NOT_FOUND: "That task isn't available any more.",
};

export function TaskRelations({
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
  const relations = useRelations(workspaceId, task.id);
  const headingId = useId();
  const remove = useRemoveRelation(workspaceId, task.id, { onError: notifyProblem });
  // A removed link takes its button with it: focus goes to the section heading.
  const headingRef = useRef<HTMLHeadingElement>(null);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="rounded-sm text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
      >
        Linked tasks
      </h3>
      {relations.isError ? (
        <SectionError
          what="Links"
          error={relations.error}
          onRetry={() => void relations.refetch()}
        />
      ) : !relations.data ? (
        <Skeleton className="h-8 w-full" />
      ) : relations.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">No linked tasks.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {relations.data.map((relation) => {
            const otherId =
              relation.sourceTaskId === task.id ? relation.targetTaskId : relation.sourceTaskId;
            return (
              <li key={relation.id} className="flex min-w-0 items-center gap-2 px-2 py-1 text-sm">
                <span
                  id={`link-${relation.id}-type`}
                  className="w-24 shrink-0 text-xs text-muted-foreground"
                >
                  {relationLabel(relation, task.id)}
                </span>
                <span id={`link-${relation.id}-task`} className="flex min-w-0">
                  {relation.otherTask ? (
                    <LinkedTask
                      workspaceId={workspaceId}
                      other={relation.otherTask}
                      projectId={task.projectId}
                      TaskLink={TaskLink}
                    />
                  ) : (
                    <RelatedTask
                      workspaceId={workspaceId}
                      taskId={otherId}
                      projectKey={projectKey}
                      projectId={task.projectId}
                      TaskLink={TaskLink}
                    />
                  )}
                </span>
                {canEdit && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="ml-auto shrink-0"
                    // Named after the task: "Remove link: Blocks DOC-12 Fix the login page".
                    id={`link-${relation.id}-remove`}
                    aria-labelledby={`link-${relation.id}-remove link-${relation.id}-type link-${relation.id}-task`}
                    pending={remove.isPending && remove.variables.id === relation.id}
                    onClick={() => {
                      remove.mutate(relation);
                      headingRef.current?.focus();
                    }}
                  >
                    <span className="sr-only">Remove link:</span>
                    <XIcon />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && (
        <AddRelation
          workspaceId={workspaceId}
          task={task}
          projectKey={projectKey}
          linked={new Set((relations.data ?? []).flatMap((r) => [r.sourceTaskId, r.targetTaskId]))}
        />
      )}
    </section>
  );
}

/**
 * A linked task's ID and title, as the relation list brings them. One in another project
 * opens on its own page; one in this project opens like any other task here.
 */
function LinkedTask({
  workspaceId,
  other,
  projectId,
  TaskLink,
}: {
  workspaceId: string;
  other: NonNullable<ListedRelation["otherTask"]>;
  projectId: string;
  TaskLink: TaskLinkComponent;
}) {
  const sameProject = other.projectId === projectId;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 font-mono text-xs text-muted-foreground">
        {other.projectKey}-{other.number}
      </span>
      {sameProject ? (
        <TaskLink taskId={other.id} className="min-w-0 truncate hover:underline">
          {other.title}
        </TaskLink>
      ) : (
        <Link
          to="/w/$workspaceId/projects/$projectId/tasks/$taskId"
          params={{ workspaceId, projectId: other.projectId, taskId: other.id }}
          className="min-w-0 truncate hover:underline"
          title="In another project"
        >
          {other.title}
        </Link>
      )}
    </span>
  );
}

/**
 * A linked task fetched on its own: only when the list didn't bring it (an older API). It
 * may be in another project, or no longer visible.
 */
function RelatedTask({
  workspaceId,
  taskId,
  projectKey,
  projectId,
  TaskLink,
}: {
  workspaceId: string;
  taskId: string;
  projectKey: string;
  projectId: string;
  TaskLink: TaskLinkComponent;
}) {
  const related = useTask(workspaceId, taskId);
  if (related.isError) {
    const gone = isApiProblem(related.error) && related.error.code === "TASK_NOT_FOUND";
    return (
      <span className="min-w-0 truncate text-muted-foreground">
        {gone ? "A task you can't open" : "Couldn't load this task"}
      </span>
    );
  }
  if (!related.data) return <Skeleton className="h-4 w-40" />;
  const sameProject = related.data.projectId === projectId;
  return (
    <span className="flex min-w-0 items-center gap-2">
      {sameProject && (
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {projectKey}-{related.data.number}
        </span>
      )}
      {sameProject ? (
        <TaskLink taskId={taskId} className="min-w-0 truncate hover:underline">
          {related.data.title}
        </TaskLink>
      ) : (
        <span className="min-w-0 truncate" title="In another project">
          {related.data.title}
        </span>
      )}
    </span>
  );
}

function AddRelation({
  workspaceId,
  task,
  projectKey,
  linked,
}: {
  workspaceId: string;
  task: Task;
  projectKey: string;
  linked: ReadonlySet<string>;
}) {
  const [type, setType] = useState<RelationType>("RELATES_TO");
  const [error, setError] = useState<string | null>(null);
  const typeId = useId();
  const add = useAddRelation(workspaceId, task.id, {
    onSuccess: () => {
      setError(null);
    },
    onError: (problem: ApiProblem) => {
      setError(ADD_MESSAGES[problem.code] ?? problemSentence(problem));
    },
  });

  return (
    <div className="flex flex-col gap-1">
      <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-2">
        <label htmlFor={typeId} className="sr-only">
          Link type
        </label>
        <Select
          value={type}
          onValueChange={(next) => {
            setType(next as RelationType);
            setError(null);
          }}
        >
          <SelectTrigger id={typeId} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ADD_TYPES.map(([value, text]) => (
              <SelectItem key={value} value={value}>
                {text}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <TaskPicker
          workspaceId={workspaceId}
          projectId={task.projectId}
          projectKey={projectKey}
          label="Find a task to link"
          placeholder={add.isPending ? "Linking…" : "Link a task"}
          disabled={add.isPending}
          invalid={!!error}
          exclude={(other) => other.id === task.id || linked.has(other.id)}
          onPick={(other) => {
            add.mutate({ targetTaskId: other.id, relationType: type });
          }}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
