import {
  queryOptions,
  useMutation,
  useQuery,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import type { ApiClient } from "@/app/create-app";
import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  readBody,
  workspaceCreatedResponse,
  workspacesResponse,
  workspaceSummaryResponse,
  type Workspace,
} from "@/lib/api/responses";

/** The signed-in user's workspaces, each with their role. Route guards load it too. */
export function workspacesQuery(api: ApiClient) {
  return queryOptions({
    queryKey: qk.workspaces(),
    queryFn: async () =>
      readBody(workspacesResponse, await unwrap<unknown>(api.GET("/api/v1/tenants"))).data.tenants,
    staleTime: 60_000,
  });
}

export function useWorkspaces() {
  const { api } = useRouteContext({ from: "__root__" });
  return useQuery(workspacesQuery(api));
}

/** Name and counts. /tenants/{id} routes take the workspace from the path, not X-Tenant-ID. */
export function useWorkspaceSummary(workspaceId: string) {
  const { api } = useRouteContext({ from: "__root__" });
  return useQuery({
    queryKey: [...qk.w(workspaceId), "summary"],
    queryFn: async () =>
      readBody(
        workspaceSummaryResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tenants/{id}", {
            params: { path: { id: workspaceId } },
          }),
        ),
      ).data.tenant,
  });
}

export interface CreateWorkspaceInput {
  name: string;
  slug: string;
}

export function useCreateWorkspace(
  options: Omit<UseMutationOptions<Workspace, ApiProblem, CreateWorkspaceInput>, "mutationFn">,
) {
  const { api, queryClient } = useRouteContext({ from: "__root__" });
  return useMutation({
    ...options,
    mutationFn: async (body) =>
      readBody(
        workspaceCreatedResponse,
        await unwrap<unknown>(api.POST("/api/v1/tenants", { body })),
      ).data.tenant,
    onSuccess: async (...args) => {
      // The list carries the role; fetch it before the new workspace's route checks it.
      await queryClient.invalidateQueries({ queryKey: qk.workspaces() });
      await options.onSuccess?.(...args);
    },
  });
}
