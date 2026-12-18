import {
  useMutation,
  useQuery,
  type QueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  customFieldCreatedResponse,
  customFieldsResponse,
  readBody,
  workspaceCreatedResponse,
  type CustomField,
  type WorkspaceWithRole,
} from "@/lib/api/responses";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

function useRoot() {
  return useRouteContext({ from: "__root__" });
}

/** Admins. The sidebar, switcher and titles read the name from the workspaces list. */
export function useRenameWorkspace(workspaceId: string, options: Options<void, { name: string }>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async (body) => {
      const { name } = readBody(
        workspaceCreatedResponse,
        await unwrap<unknown>(
          api.PATCH("/api/v1/tenants/{id}", { params: { path: { id: workspaceId } }, body }),
        ),
      ).data.tenant;
      queryClient.setQueryData<WorkspaceWithRole[]>(qk.workspaces(), (list) =>
        list?.map((w) => (w.id === workspaceId ? { ...w, name } : w)),
      );
    },
    onSuccess: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: [...qk.w(workspaceId), "summary"] });
      await options.onSuccess?.(...args);
    },
  });
}

/** Every definition in the workspace: workspace-wide and each project's own. */
export function useAllCustomFields(workspaceId: string) {
  const { api } = useRoot();
  return useQuery({
    queryKey: qk.allCustomFields(workspaceId),
    queryFn: async ({ signal }) =>
      readBody(
        customFieldsResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/custom-fields", {
            params: { header: { "X-Tenant-ID": workspaceId } },
            signal,
          }),
        ),
      ).data.customFields,
  });
}

/** Settings' list and every project's set: task forms and filters pick up the change. */
function refreshFields(queryClient: QueryClient, workspaceId: string) {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === "w" && queryKey[1] === workspaceId && queryKey.includes("custom-fields"),
  });
}

export interface NewCustomField {
  projectId?: string;
  name: string;
  fieldKey: string;
  fieldType: CustomField["fieldType"];
  options?: string[];
  isRequired: boolean;
}

export function useCreateCustomField(
  workspaceId: string,
  options: Options<CustomField, NewCustomField>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async (body) =>
      readBody(
        customFieldCreatedResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/custom-fields", {
            params: { header: { "X-Tenant-ID": workspaceId } },
            body,
          }),
        ),
      ).data.customField,
    onSuccess: async (...args) => {
      await refreshFields(queryClient, workspaceId);
      await options.onSuccess?.(...args);
    },
  });
}

export function useDeleteCustomField(workspaceId: string, options: Options<void, CustomField>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ id }) => {
      await unwrap(
        api.DELETE("/api/v1/custom-fields/{id}", {
          params: { path: { id }, header: { "X-Tenant-ID": workspaceId } },
        }),
      );
    },
    // Also after a failure: "not found" means someone else deleted it.
    onSettled: async (...args) => {
      await refreshFields(queryClient, workspaceId);
      await options.onSettled?.(...args);
    },
  });
}
