import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useMemo } from "react";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  customFieldsResponse,
  readBody,
  TASK_STATUSES,
  taskResponse,
  type Task,
} from "@/lib/api/responses";
import { retryIdempotentWrite } from "@/lib/api/retry";
import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";

import { boardResponse, taskPageResponse, type Board } from "./schemas";
import { filterableFields, toListQuery, type TaskSearch } from "./search";

/** The backend's maximum: fewer round trips while scrolling a long list. */
export const TASK_PAGE_SIZE = 100;
/** The board's maximum per column and request. */
export const BOARD_PAGE_SIZE = 50;

function useApi() {
  return useRouteContext({ from: "__root__" }).api;
}

function tenant(workspaceId: string) {
  return { "X-Tenant-ID": workspaceId };
}

/**
 * A project's tasks in the chosen order (newest first by default), 100 a page by keyset
 * cursor. The filters and sort are part of the key, so each combination is its own list and
 * going back to an earlier one is instant. The first page also brings the list's total.
 */
export function useTasks(workspaceId: string, projectId: string, search: TaskSearch) {
  const api = useApi();
  const query = { projectId, ...toListQuery(search) };
  return useInfiniteQuery({
    queryKey: tasksKey(workspaceId, projectId, search),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        taskPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks", {
            params: {
              header: tenant(workspaceId),
              query: {
                ...query,
                limit: TASK_PAGE_SIZE,
                // Counting costs the server a query: once per list is enough.
                ...(pageParam ? { cursor: pageParam } : { includeTotal: "true" as const }),
              },
            },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  });
}

/** The cache key of one task list. */
export function tasksKey(workspaceId: string, projectId: string, search: TaskSearch) {
  return qk.tasks(workspaceId, { projectId, ...toListQuery(search) });
}

/** The board's filters: the list's, less status (the columns) and sort (board order). */
function boardFilters(search: TaskSearch) {
  return toListQuery({ ...search, status: undefined, sort: undefined });
}

/** The cache key of a project's board with these filters. */
export function boardKey(workspaceId: string, projectId: string, search: TaskSearch) {
  return qk.tasks(workspaceId, { view: "board", projectId, ...boardFilters(search) });
}

/**
 * Every column's first page in one request, in board order (`GET /tasks/board`), with each
 * column's total. A column's later pages come from `useLoadMoreColumn` into the same entry.
 */
export function useBoard(workspaceId: string, projectId: string, search: TaskSearch) {
  const api = useApi();
  return useQuery({
    queryKey: boardKey(workspaceId, projectId, search),
    queryFn: async ({ signal }): Promise<Board> => {
      const { columns } = readBody(
        boardResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks/board", {
            params: {
              header: tenant(workspaceId),
              query: {
                projectId,
                ...boardFilters(search),
                limit: BOARD_PAGE_SIZE,
              },
            },
            signal,
          }),
        ),
      ).data;
      const empty = { items: [], pageInfo: { hasNextPage: false, endCursor: null, total: 0 } };
      return Object.fromEntries(
        TASK_STATUSES.map((status) => {
          const column = columns.find((c) => c.status === status);
          return [status, column ? { items: column.items, pageInfo: column.pageInfo } : empty];
        }),
      ) as Board;
    },
  });
}

/** The next page of one board column, added to the board's cache entry. */
export function useLoadMoreColumn(workspaceId: string, projectId: string, search: TaskSearch) {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = boardKey(workspaceId, projectId, search);
  return useMutation({
    mutationFn: async ({ status, cursor }: { status: TaskStatus; cursor: string }) =>
      readBody(
        taskPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks", {
            params: {
              header: tenant(workspaceId),
              query: {
                projectId,
                ...boardFilters(search),
                status,
                sort: "board",
                cursor,
                limit: BOARD_PAGE_SIZE,
              },
            },
          }),
        ),
      ).data,
    onSuccess: (page, { status }) => {
      queryClient.setQueryData<Board>(key, (board) => {
        if (!board) return board;
        const column = board[status];
        // A card moved in since can arrive again with the page: keep it once.
        const have = new Set(column.items.map((t) => t.id));
        return {
          ...board,
          [status]: {
            items: [...column.items, ...page.items.filter((t) => !have.has(t.id))],
            pageInfo: { ...page.pageInfo, total: column.pageInfo.total },
          },
        };
      });
    },
  });
}

/**
 * The custom fields the filters offer. The list doesn't wait for them: `customFieldAny`
 * matches dropdowns and multi-selects alike, so the request is the same either way.
 */
export function useFilterFields(workspaceId: string, projectId: string) {
  const customFields = useCustomFields(workspaceId, projectId);
  return useMemo(() => filterableFields(customFields.data), [customFields.data]);
}

/** The workspace's custom fields plus this project's own. They change rarely. */
export function useCustomFields(workspaceId: string, projectId: string) {
  const api = useApi();
  return useQuery({
    queryKey: qk.customFields(workspaceId, projectId),
    queryFn: async ({ signal }) =>
      readBody(
        customFieldsResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/custom-fields", {
            params: { header: tenant(workspaceId), query: { projectId } },
            signal,
          }),
        ),
      ).data.customFields,
    staleTime: 60_000,
  });
}

export interface NewTask {
  projectId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: TaskPriority;
  issueType: IssueType;
  assigneeId?: string;
  dueDate?: string;
  estimatedHours?: number;
  customFieldValues?: Record<string, unknown>;
  /** A subtask's parent (required for SUBTASK). */
  parentTaskId?: string;
}

/**
 * One Idempotency-Key per dialog opening (the caller owns it): a double click, or a retry after
 * a lost response, can't create the task twice.
 */
export function useCreateTask(
  workspaceId: string,
  options: Omit<
    UseMutationOptions<Task, ApiProblem, { values: NewTask; idempotencyKey: string }>,
    "mutationFn" | "mutationKey"
  >,
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    retry: retryIdempotentWrite,
    ...options,
    mutationFn: async ({ values, idempotencyKey }) =>
      readBody(
        taskResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/tasks", {
            params: { header: { ...tenant(workspaceId), "Idempotency-Key": idempotencyKey } },
            body: values,
          }),
        ),
      ).data.task,
    onSuccess: async (task, ...rest) => {
      queryClient.setQueryData(qk.task(workspaceId, task.id), task);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.tasks(workspaceId) }),
        // A new subtask changes its parent's subtask list and progress.
        task.parentTaskId
          ? queryClient.invalidateQueries({ queryKey: qk.task(workspaceId, task.parentTaskId) })
          : undefined,
      ]);
      await options.onSuccess?.(task, ...rest);
    },
  });
}
