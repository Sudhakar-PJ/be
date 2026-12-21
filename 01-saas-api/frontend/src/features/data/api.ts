import { useMutation, useQuery, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import { readBody, trashResponse, type TrashItem } from "@/lib/api/responses";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

function useRoot() {
  return useRouteContext({ from: "__root__" });
}

const tenant = (workspaceId: string) => ({ "X-Tenant-ID": workspaceId });

/** Owners and admins. The API sends at most 100 items and has no paging. */
export const TRASH_LIMIT = 100;

export function useTrash(workspaceId: string) {
  const { api } = useRoot();
  return useQuery({
    queryKey: qk.trash(workspaceId),
    queryFn: async ({ signal }) =>
      readBody(
        trashResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/trash", { params: { header: tenant(workspaceId) }, signal }),
        ),
      ).data.items,
  });
}

/**
 * Restores a project (with the tasks deleted along with it) or a task (with its subtasks).
 * Everything that lists projects or tasks may have changed, so the workspace's lists refetch.
 */
/** `key`: a project restored under a new key, when another project took its old one. */
export function useRestore(
  workspaceId: string,
  options: Options<void, TrashItem & { key?: string }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ key, ...item }) => {
      await unwrap(
        api.POST("/api/v1/trash/{id}/restore", {
          params: { header: tenant(workspaceId), path: { id: item.id } },
          ...(key ? { body: { key } } : {}),
        }),
      );
    },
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
