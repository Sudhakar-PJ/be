import {
  useMutation,
  useMutationState,
  useQueryClient,
  type InfiniteData,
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

interface Page {
  items: Task[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}
type Pages = InfiniteData<Page, string | undefined>;

export interface Move {
  task: Task;
  to: TaskStatus;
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
 * Moves a task to another board column: the card moves at once, then the status is saved
 * with If-Match. A failed save puts the card back and a toast says why. `columnKey` is the
 * cache key of a column, so only the two columns involved change.
 */
export function useMoveTask(
  workspaceId: string,
  projectKey: string,
  columnKey: (status: TaskStatus) => QueryKey,
) {
  const api = useRouteContext({ from: "__root__" }).api;
  const queryClient = useQueryClient();
  const header = { "X-Tenant-ID": workspaceId };

  const read = async (id: string) =>
    readBody(
      taskResponse,
      await unwrap<unknown>(api.GET("/api/v1/tasks/{id}", { params: { header, path: { id } } })),
    ).data.task;
  const save = async (id: string, version: number, status: TaskStatus) =>
    readBody(
      taskResponse,
      await unwrap<unknown>(
        api.PATCH("/api/v1/tasks/{id}", {
          params: { header, path: { id } },
          headers: { "If-Match": `"v${String(version)}"` },
          body: { status },
        }),
      ),
    ).data.task;

  const take = (task: Task, status: TaskStatus) => {
    queryClient.setQueryData<Pages>(columnKey(status), (data) => data && remove(data, task.id));
  };
  const put = (task: Task) => {
    queryClient.setQueryData<Pages>(columnKey(task.status), (data) => data && insert(data, task));
  };

  return useMutation({
    mutationKey: MOVE_KEY,
    mutationFn: async ({ task, to }: Move) => {
      try {
        return await save(task.id, task.version, to);
      } catch (error) {
        if (!isApiProblem(error) || classifyProblem(error).kind !== "version-conflict") throw error;
        // Saved by someone else since the board loaded. If they left the status alone, the
        // move still stands on top of their version; if they moved it, theirs wins.
        const latest = await read(task.id);
        if (latest.status === to) return latest;
        if (latest.status !== task.status) throw new MovedElsewhere(latest);
        return save(task.id, latest.version, to);
      }
    },
    onMutate: async ({ task, to }) => {
      // A refetch landing mid-move would put the card back in its old column.
      await Promise.all(
        [task.status, to].map((status) =>
          queryClient.cancelQueries({ queryKey: columnKey(status), exact: true }),
        ),
      );
      take(task, task.status);
      put({ ...task, status: to });
    },
    onSuccess: (saved, { to }) => {
      if (saved.status === to) {
        // Same column: swap in the saved task, so the card isn't drawn anew.
        queryClient.setQueryData<Pages>(columnKey(to), (data) => data && replace(data, saved));
      } else {
        take(saved, to);
        put(saved);
      }
      queryClient.setQueryData(qk.task(workspaceId, saved.id), saved);
      markStale(saved);
    },
    onError: (error, { task, to }) => {
      take(task, to);
      const id = `${projectKey}-${String(task.number)}`;
      if (error instanceof MovedElsewhere) {
        put(error.latest);
        queryClient.setQueryData(qk.task(workspaceId, task.id), error.latest);
        markStale(error.latest);
        showToast((toast) =>
          toast.info(`${id} was moved by someone else`, {
            description: `It's in ${STATUS_LABEL[error.latest.status]} now.`,
          }),
        );
        return;
      }
      put(task);
      if (!isApiProblem(error)) {
        showToast((toast) => toast.error(`${id} stayed in ${STATUS_LABEL[task.status]}`));
        return;
      }
      // These leave the page (central handling); a toast about the card would be noise.
      const kind = classifyProblem(error).kind;
      if (kind === "workspace-policy" || kind === "workspace-lost") return;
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
   * next shown. Not now: refetching every column after each move would eat the rate limit.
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

function replace(data: Pages, task: Task): Pages {
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((t) => (t.id === task.id ? task : t)),
    })),
  };
}

function remove(data: Pages, id: string): Pages {
  return {
    ...data,
    pages: data.pages.map((page) =>
      page.items.some((t) => t.id === id)
        ? { ...page, items: page.items.filter((t) => t.id !== id) }
        : page,
    ),
  };
}

/** Where the server would list it: newest first. Past the loaded pages, it goes last. */
function insert(data: Pages, task: Task): Pages {
  if (data.pages.length === 0) return data;
  const older = (t: Task) => t.createdAt < task.createdAt;
  let pageIndex = data.pages.findIndex((page) => page.items.some(older));
  if (pageIndex === -1) pageIndex = data.pages.length - 1;
  return {
    ...data,
    pages: data.pages.map((page, i) => {
      if (i !== pageIndex) return page;
      const items = page.items.filter((t) => t.id !== task.id);
      const at = items.findIndex(older);
      items.splice(at === -1 ? items.length : at, 0, task);
      return { ...page, items };
    }),
  };
}
