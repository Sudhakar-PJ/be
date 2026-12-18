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
  taskResponse,
  tasksPageResponse,
  type Task,
} from "@/lib/api/responses";
import { retryIdempotentWrite } from "@/lib/api/retry";
import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";

import { filterableFields, toListQuery, type TaskSearch } from "./search";

/** The backend's maximum: fewer round trips while scrolling a long list. */
export const TASK_PAGE_SIZE = 100;

function useApi() {
  return useRouteContext({ from: "__root__" }).api;
}

function tenant(workspaceId: string) {
  return { "X-Tenant-ID": workspaceId };
}

/**
 * A project's tasks, newest first (the only order the API offers), 100 a page by keyset
 * cursor. The filters are part of the key, so each filter combination is its own list and
 * going back to an earlier one is instant.
 */
export function useTasks(
  workspaceId: string,
  projectId: string,
  search: TaskSearch,
  multiSelectKeys: ReadonlySet<string>,
  { wait = false }: { wait?: boolean } = {},
) {
  const api = useApi();
  const query = { projectId, ...toListQuery(search, multiSelectKeys) };
  return useInfiniteQuery({
    // `wait` holds the request back; otherwise the default (signed in) applies.
    ...(wait ? { enabled: false } : {}),
    queryKey: tasksKey(workspaceId, projectId, search, multiSelectKeys),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        tasksPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks", {
            params: {
              header: tenant(workspaceId),
              query: {
                ...query,
                limit: TASK_PAGE_SIZE,
                ...(pageParam ? { cursor: pageParam } : {}),
              },
            },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  });
}

/** The cache key of one task list (a board column is a list with one status). */
export function tasksKey(
  workspaceId: string,
  projectId: string,
  search: TaskSearch,
  multiSelectKeys: ReadonlySet<string>,
) {
  return qk.tasks(workspaceId, { projectId, ...toListQuery(search, multiSelectKeys) });
}

/**
 * The custom fields the filters offer. A custom field filter waits for their definitions
 * (`ready`): a multi-select filter is sent differently from a dropdown one.
 */
export function useFilterFields(workspaceId: string, projectId: string, search: TaskSearch) {
  const customFields = useCustomFields(workspaceId, projectId);
  const fields = useMemo(() => filterableFields(customFields.data), [customFields.data]);
  const multiSelectKeys = useMemo(
    () => new Set(fields.filter((f) => f.fieldType === "MULTI_SELECT").map((f) => f.fieldKey)),
    [fields],
  );
  const ready = !search.cf || customFields.isSuccess || customFields.isError;
  return { fields, multiSelectKeys, ready };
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
