import { useNavigate } from "@tanstack/react-router";
import { FolderIcon, SquareCheckIcon } from "lucide-react";
import { useRef, useState } from "react";

import { ErrorState } from "@/components/states/error-state";
import { notifyFailure, showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useProjects } from "@/features/projects/api";
import type { ApiProblem } from "@/lib/api/problem";
import type { TrashItem } from "@/lib/api/responses";

import { TRASH_LIMIT, useRestore, useTrash } from "./api";
import { arrange, type Entry } from "./arrange";
import { RestoreKeyDialog } from "./restore-key-dialog";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const date = (iso: string) => day.format(new Date(iso));

/** Why a restore was refused, in words that say what to do. Other codes: the server's. */
const REFUSED: Record<string, string> = {
  PARENT_PROJECT_DELETED: "Its project is in the trash. Restore the project first.",
  PARENT_TASK_DELETED: "Its parent task is in the trash. Restore that task first.",
  TRASH_ITEM_NOT_FOUND:
    "It isn't in the trash any more: someone restored it, or it was deleted for good.",
};

export function Trash({ workspaceId }: { workspaceId: string }) {
  const trash = useTrash(workspaceId);
  // Names of live projects, from the pages already loaded: no request per row.
  const projects = useProjects(workspaceId);
  const heading = useRef<HTMLHeadingElement>(null);
  const navigate = useNavigate();
  // A project whose key another project took since: asked for a new key.
  const [needsKey, setNeedsKey] = useState<TrashItem | null>(null);

  const restored = (item: TrashItem) => {
    // The row is gone; the cache reaches React on the next tick.
    setTimeout(() => heading.current?.focus());
    showToast((toast) =>
      toast.success(`${item.title} restored`, {
        action: {
          label: "Open",
          onClick: () => {
            void (item.entityType === "PROJECT"
              ? navigate({
                  to: "/w/$workspaceId/projects/$projectId",
                  params: { workspaceId, projectId: item.id },
                })
              : navigate({
                  to: "/w/$workspaceId/projects/$projectId/tasks/$taskId",
                  params: { workspaceId, projectId: item.projectId, taskId: item.id },
                }));
          },
        },
      }),
    );
  };

  const restore = useRestore(workspaceId, {
    onSuccess: (_, item) => {
      restored(item);
    },
    onError: (problem: ApiProblem, item) => {
      if (problem.code === "PROJECT_KEY_ALREADY_EXISTS" && item.entityType === "PROJECT") {
        setNeedsKey(item);
        return;
      }
      const why = REFUSED[problem.code];
      if (problem.code === "TRASH_ITEM_NOT_FOUND") void trash.refetch();
      if (why)
        showToast((toast) => toast.error(`${item.title} wasn't restored`, { description: why }));
      else notifyFailure(`${item.title} wasn't restored`, problem);
    },
  });

  const liveName = (id: string) =>
    projects.data?.pages.flatMap((p) => p.projects).find((p) => p.id === id)?.name ?? null;
  const entries = trash.data ? arrange(trash.data, liveName) : [];

  return (
    <section aria-labelledby="trash-heading" className="flex flex-col gap-3">
      <div>
        <h2
          id="trash-heading"
          ref={heading}
          tabIndex={-1}
          className="rounded-sm text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          Trash
        </h2>
        <p className="text-sm text-muted-foreground">
          Deleted projects and tasks stay here for 30 days, then they're deleted for good.
        </p>
      </div>

      {trash.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : trash.isError ? (
        <ErrorState error={trash.error} onRetry={() => void trash.refetch()} />
      ) : entries.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>The trash is empty</EmptyTitle>
            <EmptyDescription>Nothing was deleted in the last 30 days.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul aria-label="Trash" className="divide-y rounded-lg border">
          {entries.map((entry) => (
            <TrashRow
              key={entry.item.id}
              entry={entry}
              restoring={restore.isPending && restore.variables.id === entry.item.id}
              disabled={restore.isPending}
              onRestore={() => {
                restore.mutate(entry.item);
              }}
            />
          ))}
        </ul>
      )}
      <RestoreKeyDialog
        workspaceId={workspaceId}
        item={needsKey}
        onRestored={(item) => {
          setNeedsKey(null);
          restored(item);
        }}
        onClose={() => {
          setNeedsKey(null);
        }}
      />
      {trash.data && trash.data.length >= TRASH_LIMIT && (
        <p className="text-sm text-muted-foreground">
          Showing the {TRASH_LIMIT} most recently deleted. Restore some to see older ones.
        </p>
      )}
    </section>
  );
}

function TrashRow({
  entry: { item, withTasks, blockedBy, projectName },
  restoring,
  disabled,
  onRestore,
}: {
  entry: Entry;
  restoring: boolean;
  disabled: boolean;
  onRestore: () => void;
}) {
  const project = item.entityType === "PROJECT";
  const Icon = project ? FolderIcon : SquareCheckIcon;
  const what = project
    ? withTasks > 0
      ? `Project, with ${String(withTasks)} ${withTasks === 1 ? "task" : "tasks"}`
      : "Project"
    : projectName
      ? `Task in ${projectName}`
      : "Task";
  return (
    <li
      id={`trash-${item.id}`}
      tabIndex={-1}
      className="flex items-start gap-3 p-3 outline-none focus:bg-accent"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm font-medium break-words">{item.title}</span>
        <p className="text-sm break-words text-muted-foreground">{what}</p>
        <p className="text-xs text-muted-foreground tabular-nums">
          Deleted {date(item.deletedAt)} · kept until {date(item.expiresAt)}
        </p>
      </div>
      {blockedBy ? (
        <Button
          variant="link"
          size="sm"
          className="h-auto shrink-0 py-1"
          onClick={() => {
            // Its project is in this list: take the user there.
            const row = document.getElementById(`trash-${blockedBy.id}`);
            row?.scrollIntoView({ block: "nearest" });
            row?.focus();
          }}
        >
          Restore its project first
          <span className="sr-only">, to restore {item.title}</span>
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Restore ${item.title}`}
          pending={disabled}
          onClick={onRestore}
        >
          {restoring && <Spinner data-icon="inline-start" />}
          Restore
        </Button>
      )}
    </li>
  );
}
