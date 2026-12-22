import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  activityPageResponse,
  readBody,
  relationResponse,
  subtasksResponse,
  taskResponse,
  tasksPageResponse,
  type RelationType,
  type Task,
  type TaskRelation,
} from "@/lib/api/responses";
import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";

import { listedRelationsResponse } from "./schemas";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

function useApi() {
  return useRouteContext({ from: "__root__" }).api;
}

function tenant(workspaceId: string) {
  return { "X-Tenant-ID": workspaceId };
}

export function useTask(workspaceId: string, taskId: string) {
  const api = useApi();
  return useQuery({
    queryKey: qk.task(workspaceId, taskId),
    queryFn: async ({ signal }) =>
      readBody(
        taskResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks/{id}", {
            params: { header: tenant(workspaceId), path: { id: taskId } },
            signal,
          }),
        ),
      ).data.task,
  });
}

/** The fields a PATCH can change. `null` clears a field. */
export interface TaskChanges {
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  issueType?: IssueType;
  assigneeId?: string | null;
  parentTaskId?: string | null;
  dueDate?: string | null;
  estimatedHours?: number | null;
  loggedHours?: number;
  customFieldValues?: Record<string, unknown>;
}

/**
 * Saves `changes` only if the task is still at `version` (If-Match). If someone else saved
 * first the server answers 412 PRECONDITION_FAILED and nothing is overwritten: the caller
 * shows the conflict.
 */
export function useUpdateTask(
  workspaceId: string,
  taskId: string,
  options: Options<Task, { version: number; changes: TaskChanges }>,
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: async ({ version, changes }) =>
      readBody(
        taskResponse,
        await unwrap<unknown>(
          api.PATCH("/api/v1/tasks/{id}", {
            params: { header: tenant(workspaceId), path: { id: taskId } },
            headers: { "If-Match": `"v${String(version)}"` },
            body: changes,
          }),
        ),
      ).data.task,
    onSuccess: async (task, vars, ...rest) => {
      queryClient.setQueryData(qk.task(workspaceId, task.id), task);
      // The form takes the saved version first; the lists catch up in the background.
      await options.onSuccess?.(task, vars, ...rest);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.tasks(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: qk.taskPart(workspaceId, task.id, "activity") }),
        // A status or parent change moves a parent's progress (the old parent's too).
        queryClient.invalidateQueries({
          queryKey: qk.w(workspaceId),
          predicate: (query) => query.queryKey[4] === "subtasks",
        }),
      ]);
    },
  });
}

/** The latest saved task, read fresh (for the conflict view): never from the cache. */
export function useFetchLatestTask(workspaceId: string, taskId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return async () => {
    const task = readBody(
      taskResponse,
      await unwrap<unknown>(
        api.GET("/api/v1/tasks/{id}", {
          params: { header: tenant(workspaceId), path: { id: taskId } },
        }),
      ),
    ).data.task;
    queryClient.setQueryData(qk.task(workspaceId, taskId), task);
    return task;
  };
}

/** Moves the task to the trash (admins). `restore` brings it back within 30 days. */
export function useDeleteTask(workspaceId: string, options: Options<void, Task>) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: async (task) => {
      await unwrap(
        api.DELETE("/api/v1/tasks/{id}", {
          params: { header: tenant(workspaceId), path: { id: task.id } },
        }),
      );
    },
    onSuccess: async (data, task, ...rest) => {
      queryClient.removeQueries({ queryKey: qk.task(workspaceId, task.id) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.tasks(workspaceId) }),
        task.parentTaskId
          ? queryClient.invalidateQueries({ queryKey: qk.task(workspaceId, task.parentTaskId) })
          : undefined,
      ]);
      await options.onSuccess?.(data, task, ...rest);
    },
  });
}

export function useRestoreTask(workspaceId: string, options: Options<void, Task> = {}) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: async (task) => {
      await unwrap(
        api.POST("/api/v1/trash/{id}/restore", {
          params: { header: tenant(workspaceId), path: { id: task.id } },
        }),
      );
    },
    onSuccess: async (data, task, ...rest) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.tasks(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: qk.task(workspaceId, task.id) }),
        task.parentTaskId
          ? queryClient.invalidateQueries({ queryKey: qk.task(workspaceId, task.parentTaskId) })
          : undefined,
      ]);
      await options.onSuccess?.(data, task, ...rest);
    },
  });
}

export function useSubtasks(workspaceId: string, taskId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: qk.taskPart(workspaceId, taskId, "subtasks"),
    ...(enabled ? {} : { enabled: false }),
    queryFn: async ({ signal }) =>
      readBody(
        subtasksResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks/{id}/subtasks", {
            params: { header: tenant(workspaceId), path: { id: taskId } },
            signal,
          }),
        ),
      ).data,
  });
}

export function useRelations(workspaceId: string, taskId: string) {
  const api = useApi();
  return useQuery({
    queryKey: qk.taskPart(workspaceId, taskId, "relations"),
    queryFn: async ({ signal }) =>
      readBody(
        listedRelationsResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks/{id}/relations", {
            params: { header: tenant(workspaceId), path: { id: taskId } },
            signal,
          }),
        ),
      ).data.relations,
  });
}

/** Both ends list the relation, so both tasks' relation lists are refreshed. */
export function useAddRelation(
  workspaceId: string,
  taskId: string,
  options: Options<TaskRelation, { targetTaskId: string; relationType: RelationType }>,
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: async (body) =>
      readBody(
        relationResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/tasks/{id}/relations", {
            params: { header: tenant(workspaceId), path: { id: taskId } },
            body,
          }),
        ),
      ).data.relation,
    onSuccess: async (relation, ...rest) => {
      await Promise.all(
        [relation.sourceTaskId, relation.targetTaskId].map((id) =>
          queryClient.invalidateQueries({ queryKey: qk.taskPart(workspaceId, id, "relations") }),
        ),
      );
      await options.onSuccess?.(relation, ...rest);
    },
  });
}

export function useRemoveRelation(
  workspaceId: string,
  taskId: string,
  options: Options<void, TaskRelation> = {},
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: async (relation) => {
      await unwrap(
        api.DELETE("/api/v1/tasks/{id}/relations/{relationId}", {
          params: {
            header: tenant(workspaceId),
            path: { id: taskId, relationId: relation.id },
          },
        }),
      );
    },
    onSuccess: async (data, relation, ...rest) => {
      await Promise.all(
        [relation.sourceTaskId, relation.targetTaskId].map((id) =>
          queryClient.invalidateQueries({ queryKey: qk.taskPart(workspaceId, id, "relations") }),
        ),
      );
      await options.onSuccess?.(data, relation, ...rest);
    },
  });
}

const ACTIVITY_PAGE = 20;

/** The task's history, newest first, 20 at a time. */
export function useActivity(workspaceId: string, taskId: string) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: qk.taskPart(workspaceId, taskId, "activity"),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        activityPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks/{id}/activity", {
            params: {
              header: tenant(workspaceId),
              path: { id: taskId },
              query: { limit: ACTIVITY_PAGE, ...(pageParam ? { cursor: pageParam } : {}) },
            },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  });
}

/**
 * Tasks in a project whose title matches `text`, for choosing a parent or a related task.
 * Waits until there's something to search for.
 */
export function useTaskSearch(workspaceId: string, projectId: string, text: string) {
  const api = useApi();
  const search = text.trim();
  return useQuery({
    queryKey: [...qk.tasks(workspaceId, { projectId, search, picker: true })],
    ...(search ? {} : { enabled: false }),
    queryFn: async ({ signal }) =>
      readBody(
        tasksPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tasks", {
            params: {
              header: tenant(workspaceId),
              query: { projectId, search, limit: 20 },
            },
            signal,
          }),
        ),
      ).data.items,
    staleTime: 10_000,
  });
}
