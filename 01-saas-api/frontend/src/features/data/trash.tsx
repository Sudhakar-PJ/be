import { Link, useNavigate } from "@tanstack/react-router";
import { FolderIcon, SquareCheckIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ErrorState } from "@/components/states/error-state";
import { notifyFailure, showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { ApiProblem } from "@/lib/api/problem";
import type { RestoredItem, TrashItem } from "@/lib/api/responses";

import { useRestore, useTrash } from "./api";
import { arrange, itemKey, parentKey, settled, type Entry } from "./arrange";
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
  const heading = useRef<HTMLHeadingElement>(null);
  const navigate = useNavigate();
  // A project whose key another project took since: asked for a new key.
  const [needsKey, setNeedsKey] = useState<TrashItem | null>(null);

  /** `result`: the server's answer, under the item's resulting key (a project's may be new). */
  const restored = (item: TrashItem, result: RestoredItem) => {
    const key = result.entityType === "PROJECT" ? result.projectKey : null;
    const renamed = key !== null && key !== item.projectKey ? key : null;
    // The row is gone; the cache reaches React on the next tick.
    setTimeout(() => heading.current?.focus());
    showToast((toast) =>
      toast.success(
        renamed ? `${result.title} restored as ${renamed}` : `${result.title} restored`,
        {
          ...(renamed
            ? {
                description: `Its key is now ${renamed}: its tasks keep their numbers (${renamed}-1, …).`,
              }
            : {}),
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
        },
      ),
    );
  };

  const restore = useRestore(workspaceId, {
    onSuccess: (result, item) => {
      restored(item, result);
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

  const items = trash.data?.pages.flatMap((page) => page.items) ?? [];
  const entries = arrange(settled(items, trash.hasNextPage));
  // A whole page from one delete (a big project): its row is on a later page.
  const waiting = trash.hasNextPage && items.length > 0 && entries.length === 0;
  const { fetchNextPage, isFetchingNextPage, isFetchNextPageError } = trash;
  useEffect(() => {
    // Once: after a failure, Retry asks again.
    if (waiting && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [waiting, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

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
      ) : trash.isError && (waiting || items.length === 0) ? (
        <ErrorState
          error={trash.error}
          onRetry={() => void (waiting ? fetchNextPage() : trash.refetch())}
        />
      ) : waiting ? (
        <Skeleton className="h-32 w-full" />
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
              workspaceId={workspaceId}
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
        onRestored={(item, result) => {
          setNeedsKey(null);
          restored(item, result);
        }}
        onClose={() => {
          setNeedsKey(null);
        }}
      />
      {isFetchNextPageError && !waiting && (
        <p role="alert" className="text-sm text-destructive">
          Older items didn't load. Try again.
        </p>
      )}
      {trash.hasNextPage && !waiting && (
        <Button
          variant="outline"
          className="self-start"
          pending={isFetchingNextPage}
          onClick={() => void fetchNextPage()}
        >
          {isFetchingNextPage && <Spinner data-icon="inline-start" />}
          Show older
        </Button>
      )}
    </section>
  );
}

function TrashRow({
  entry: { item, withTasks, withSubtasks, blockedBy, parent },
  workspaceId,
  restoring,
  disabled,
  onRestore,
}: {
  entry: Entry;
  workspaceId: string;
  restoring: boolean;
  disabled: boolean;
  onRestore: () => void;
}) {
  const project = item.entityType === "PROJECT";
  const Icon = project ? FolderIcon : SquareCheckIcon;
  // A parent outside the trash is named by its key, linked to the task.
  const liveParent = item.parentTaskId !== null && !parent ? parentKey(item) : null;
  const kind =
    item.parentTaskId === null
      ? "Task"
      : parent
        ? `Subtask of ${itemKey(parent)}`
        : liveParent
          ? "Subtask of"
          : "Subtask";
  const rest = project
    ? `Project${with_(withTasks, "task")}`
    : ` in ${item.projectName}${with_(withSubtasks, "subtask")}`;
  return (
    <li
      id={`trash-${item.id}`}
      tabIndex={-1}
      className="flex items-start gap-3 p-3 outline-none focus:bg-accent"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm font-medium break-words">
          <span className="font-mono text-xs font-normal text-muted-foreground">
            {itemKey(item)}
          </span>{" "}
          {item.title}
        </span>
        <p className="text-sm break-words text-muted-foreground">
          {!project && kind}
          {liveParent && item.parentTaskId !== null && (
            <>
              {" "}
              <Link
                to="/w/$workspaceId/projects/$projectId/tasks/$taskId"
                params={{ workspaceId, projectId: item.projectId, taskId: item.parentTaskId }}
                className="font-mono text-xs underline underline-offset-4 hover:text-foreground"
              >
                {liveParent}
              </Link>
            </>
          )}
          {rest}
        </p>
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
            // What blocks it is in this list: take the user there.
            const row = document.getElementById(`trash-${blockedBy.row.id}`);
            row?.scrollIntoView({ block: "nearest" });
            row?.focus();
          }}
        >
          {blockedBy.kind === "project" ? "Restore its project first" : "Restore its parent first"}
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

/** ", with 3 tasks"; nothing for none. */
function with_(count: number, noun: string): string {
  if (count === 0) return "";
  return `, with ${String(count)} ${count === 1 ? noun : `${noun}s`}`;
}
