import { useInfiniteQuery, useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  readBody,
  restoreResponse,
  trashPageResponse,
  type RestoredItem,
  type TrashItem,
} from "@/lib/api/responses";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

function useRoot() {
  return useRouteContext({ from: "__root__" });
}

const tenant = (workspaceId: string) => ({ "X-Tenant-ID": workspaceId });

/** Owners and admins. Newest deletion first, in pages of this many. */
export const TRASH_PAGE = 50;

export function useTrash(workspaceId: string) {
  const { api } = useRoot();
  return useInfiniteQuery({
    queryKey: qk.trash(workspaceId),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        trashPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/trash", {
            params: {
              header: tenant(workspaceId),
              query: { limit: TRASH_PAGE, ...(pageParam ? { cursor: pageParam } : {}) },
            },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  });
}

/**
 * Restores a project (with the tasks deleted along with it) or a task (with its subtasks).
 * Everything that lists projects or tasks may have changed, so the workspace's lists refetch.
 * `key`: restore a project under a new key, when another project took its old one (its tasks
 * keep their numbers and take the new key). Resolves to the item under its resulting key.
 */
export function useRestore(
  workspaceId: string,
  options: Options<RestoredItem, TrashItem & { key?: string }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ key, ...item }) =>
      readBody(
        restoreResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/trash/{id}/restore", {
            params: { header: tenant(workspaceId), path: { id: item.id } },
            ...(key ? { body: { key } } : {}),
          }),
        ),
      ).data.restored,
    onSuccess: async (...args) => {
      const item = args[1];
      await Promise.all(
        [
          qk.trash(workspaceId),
          item.entityType === "PROJECT"
            ? qk.project(workspaceId, item.id)
            : qk.task(workspaceId, item.id),
          qk.projects(workspaceId),
          qk.tasks(workspaceId),
          [...qk.w(workspaceId), "summary"],
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      await options.onSuccess?.(...args);
    },
  });
}
