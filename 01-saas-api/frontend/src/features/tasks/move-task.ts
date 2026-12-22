import {
  useMutation,
  useMutationState,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { notifyFailure, showToast } from "@/components/states/notify-problem";
import { unwrap } from "@/lib/api/client";
import { classifyProblem } from "@/lib/api/errors";
import { isApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import { readBody, taskResponse, type Task } from "@/lib/api/responses";
import type { TaskStatus } from "@/lib/api/types";
import { STATUS_LABEL } from "@/lib/task-labels";

import type { Board } from "./schemas";

/**
 * Where a card goes in its (new) column, as the API takes it: right after `above`, right
 * before `below`. A side left out means "whatever is next to the other one"; `null` means
 * the column's end on that side. An empty object is the top of the column.
 */
export interface Placement {
  above?: string | null;
  below?: string | null;
}

/**
 * The placement the API takes for a drop into `slot` of a column showing `others` (the
 * dragged card left out). With filters on, cards next to each other on screen may not be in
 * the column, so only one neighbour is named; without, both are, and the API refuses the move
 * (BOARD_ORDER_CHANGED) if they're no longer next to each other.
 */
export function placementFor(
  others: Task[],
  slot: number,
  { filtered, hasMore }: { filtered: boolean; hasMore: boolean },
): Placement {
  const above = others[slot - 1];
  const below = others[slot];
  if (filtered) {
    if (above) return { above: above.id };
    return below ? { below: below.id } : {};
  }
  // Past the last loaded card, what comes next isn't known: name only the card above.
  if (!below && hasMore) return { above: above?.id ?? null };
  return { above: above?.id ?? null, below: below?.id ?? null };
}

export interface Move {
  task: Task;
  to: TaskStatus;
  placement: Placement;
}

/** Someone else changed the task's status first: `latest` is where it is now. */
class MovedElsewhere extends Error {
  readonly latest: Task;
  constructor(latest: Task) {
    super("The task was moved by someone else");
    this.latest = latest;
  }
}

const MOVE_KEY = ["move-task"] as const;

/**
 * Moves a card on the board: to another column, or to another place in its own. The card
 * moves at once, then the status (if it changed) and the place are saved with If-Match. A
 * failed save puts the card back and a toast says why. `boardKey` is the board's cache key.
 */
export function useMoveTask(workspaceId: string, projectKey: string, boardKey: QueryKey) {
  const api = useRouteContext({ from: "__root__" }).api;
  const queryClient = useQueryClient();
  const header = { "X-Tenant-ID": workspaceId };

  const read = async (id: string) =>
    readBody(
      taskResponse,
      await unwrap<unknown>(api.GET("/api/v1/tasks/{id}", { params: { header, path: { id } } })),
    ).data.task;
  const save = async (task: Task, version: number, to: TaskStatus, placement: Placement) =>
    readBody(
      taskResponse,
      await unwrap<unknown>(
        api.PATCH("/api/v1/tasks/{id}", {
          params: { header, path: { id: task.id } },
          headers: { "If-Match": `"v${String(version)}"` },
          body: { ...(to !== task.status ? { status: to } : {}), boardPlacement: placement },
        }),
      ),
    ).data.task;

  const update = (change: (board: Board) => Board) => {
    queryClient.setQueryData<Board>(boardKey, (board) => board && change(board));
  };

  return useMutation({
    mutationKey: MOVE_KEY,
    mutationFn: async ({ task, to, placement }: Move) => {
      try {
        return await save(task, task.version, to, placement);
      } catch (error) {
        if (!isApiProblem(error) || classifyProblem(error).kind !== "version-conflict") throw error;
        // Saved by someone else since the board loaded. If they left the status alone, the
        // move still stands on top of their version; if they moved it, theirs wins.
        const latest = await read(task.id);
        if (to !== task.status && latest.status === to) return latest;
        if (latest.status !== task.status) throw new MovedElsewhere(latest);
        return save(latest, latest.version, to, placement);
      }
    },
    onMutate: async ({ task, to, placement }) => {
      // A refetch landing mid-move would put the card back where it was.
      await queryClient.cancelQueries({ queryKey: boardKey, exact: true });
      const board = queryClient.getQueryData<Board>(boardKey);
      // Where it was, so a failed save can put it back in the same place.
      const index = board?.[task.status].items.findIndex((t) => t.id === task.id) ?? -1;
      update((b) => place(take(b, task.id), { ...task, status: to }, placement));
      return { index };
    },
    onSuccess: (saved, { to }) => {
      update((b) => {
        if (saved.status === to) return swap(b, saved);
        // Someone else's move won (see mutationFn): it lands on top of its column.
        return place(take(b, saved.id), saved, {});
      });
      queryClient.setQueryData(qk.task(workspaceId, saved.id), saved);
      markStale(saved);
    },
    onError: (error, { task }, context) => {
      const id = `${projectKey}-${String(task.number)}`;
      if (error instanceof MovedElsewhere) {
        update((b) => place(take(b, task.id), error.latest, {}));
        queryClient.setQueryData(qk.task(workspaceId, task.id), error.latest);
        markStale(error.latest);
        showToast((toast) =>
          toast.info(`${id} was moved by someone else`, {
            description: `It's in ${STATUS_LABEL[error.latest.status]} now.`,
          }),
        );
        return;
      }
      update((b) => putBack(take(b, task.id), task, context?.index ?? 0));
      if (!isApiProblem(error)) {
        showToast((toast) => toast.error(`${id} stayed in ${STATUS_LABEL[task.status]}`));
        return;
      }
      // These leave the page (central handling); a toast about the card would be noise.
      const kind = classifyProblem(error).kind;
      if (kind === "workspace-policy" || kind === "workspace-lost") return;
      if (error.code === "BOARD_ORDER_CHANGED") {
        // The cards it was dropped between have moved since the board loaded: show the board
        // as it is now, so the next try lands where it's aimed.
        void queryClient.invalidateQueries({ queryKey: boardKey, exact: true });
        showToast((toast) =>
          toast.info(`${id} wasn't moved`, {
            description:
              "Someone else moved cards in that column meanwhile. The board now shows the latest order: try again.",
          }),
        );
        return;
      }
      if (error.code === "OPEN_SUBTASKS_EXIST") {
        // An expected rule, not a fault: the task detail's words, no support ID.
        showToast((toast) =>
          toast.error(`${id} stayed in ${STATUS_LABEL[task.status]}`, {
            description: "Its subtasks aren't all done. Finish or cancel them first.",
          }),
        );
        return;
      }
      notifyFailure(`${id} stayed in ${STATUS_LABEL[task.status]}`, error);
    },
  });

  /**
   * Other views of this task (the list, its history, its parent's progress) refresh when
   * next shown. Not now: refetching after each move would eat the rate limit.
   */
  function markStale(task: Task) {
    const stale = { refetchType: "none" } as const;
    void queryClient.invalidateQueries({ queryKey: qk.tasks(workspaceId), ...stale });
    void queryClient.invalidateQueries({
      queryKey: qk.taskPart(workspaceId, task.id, "activity"),
      ...stale,
    });
    if (task.parentTaskId) {
      void queryClient.invalidateQueries({
        queryKey: qk.task(workspaceId, task.parentTaskId),
        ...stale,
      });
    }
  }
}

/** IDs of the tasks whose move is still being saved: their cards can't be picked up. */
export function useMovingTaskIds(): ReadonlySet<string> {
  const ids = useMutationState({
    filters: { mutationKey: MOVE_KEY, status: "pending" },
    select: (mutation) => (mutation.state.variables as Move | undefined)?.task.id,
  });
  return new Set(ids.filter((id): id is string => !!id));
}

/** The board without the card, its column's total one less. */
export function take(board: Board, id: string): Board {
  for (const status of Object.keys(board) as TaskStatus[]) {
    const column = board[status];
    if (!column.items.some((t) => t.id === id)) continue;
    const { total } = column.pageInfo;
    return {
      ...board,
      [status]: {
        items: column.items.filter((t) => t.id !== id),
        pageInfo: { ...column.pageInfo, total: total === undefined ? total : total - 1 },
      },
    };
  }
  return board;
}

/** Adds the card to its status's column, its total one more. */
function add(board: Board, task: Task, at: (items: Task[]) => number): Board {
  const column = board[task.status];
  const items = column.items.filter((t) => t.id !== task.id);
  items.splice(Math.max(0, Math.min(at(items), items.length)), 0, task);
  const { total } = column.pageInfo;
  return {
    ...board,
    [task.status]: {
      items,
      pageInfo: { ...column.pageInfo, total: total === undefined ? total : total + 1 },
    },
  };
}

/** Puts the card where the placement says (the board must not hold it). */
export function place(board: Board, task: Task, placement: Placement): Board {
  return add(board, task, (items) => {
    if (placement.above) {
      const i = items.findIndex((t) => t.id === placement.above);
      if (i !== -1) return i + 1;
    }
    if (placement.below) {
      const i = items.findIndex((t) => t.id === placement.below);
      if (i !== -1) return i;
    }
    // After a card that isn't loaded, or past the loaded end: last of what's shown.
    if (placement.above || placement.below === null) return items.length;
    return 0;
  });
}

function putBack(board: Board, task: Task, index: number): Board {
  return add(board, task, () => (index === -1 ? 0 : index));
}

/** The saved task in place of the moved card (same spot), so the card isn't drawn anew. */
function swap(board: Board, task: Task): Board {
  const column = board[task.status];
  return {
    ...board,
    [task.status]: {
      ...column,
      items: column.items.map((t) => (t.id === task.id ? task : t)),
    },
  };
}
