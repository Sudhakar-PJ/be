import {
  keepPreviousData,
  useInfiniteQuery,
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
  projectsPageResponse,
  readBody,
  workspaceCreatedResponse,
  type CustomField,
  type WorkspaceWithRole,
} from "@/lib/api/responses";

import { auditLogPageResponse, auditRange, type AuditFilters } from "./audit-schema";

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

export interface SecurityPolicyChange {
  enforce2fa?: boolean;
  ssoRequired?: boolean;
  allowedSsoDomains?: string[];
  membersCanCreateTokens?: boolean;
}

/** Owners. The policies live on the workspace row, so the workspaces list takes the answer. */
export function useUpdateSecurityPolicy(
  workspaceId: string,
  options: Options<void, SecurityPolicyChange>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async (body) => {
      const { tenant } = readBody(
        workspaceCreatedResponse,
        await unwrap<unknown>(
          api.PATCH("/api/v1/tenants/{id}/security", {
            params: { path: { id: workspaceId } },
            body,
          }),
        ),
      ).data;
      queryClient.setQueryData<WorkspaceWithRole[]>(qk.workspaces(), (list) =>
        list?.map((w) =>
          w.id === workspaceId
            ? {
                ...w,
                enforce2fa: tenant.enforce2fa,
                ssoRequired: tenant.ssoRequired,
                allowedSsoDomains: tenant.allowedSsoDomains,
                membersCanCreateTokens: tenant.membersCanCreateTokens,
              }
            : w,
        ),
      );
    },
  });
}

export interface CustomFieldChange {
  name?: string;
  options?: string[];
  isRequired?: boolean;
}

/** Admins. Only the name, the options and "required" can change: key, type and scope can't. */
export function useUpdateCustomField(
  workspaceId: string,
  options: Options<CustomField, { id: string; change: CustomFieldChange }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ id, change }) =>
      readBody(
        customFieldCreatedResponse,
        await unwrap<unknown>(
          api.PATCH("/api/v1/custom-fields/{id}", {
            params: { path: { id }, header: { "X-Tenant-ID": workspaceId } },
            body: change,
          }),
        ),
      ).data.customField,
    // Also after a failure: "not found" means someone else deleted it.
    onSettled: async (...args) => {
      await refreshFields(queryClient, workspaceId);
      await options.onSettled?.(...args);
    },
  });
}

const AUDIT_PAGE = 50;

/** Admins: the workspace's audit trail, newest first, a page at a time. */
export function useAuditLog(workspaceId: string, filters: AuditFilters) {
  const { api } = useRoot();
  return useInfiniteQuery({
    queryKey: [...qk.w(workspaceId), "audit-logs", filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        auditLogPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tenants/{id}/audit-logs", {
            params: {
              path: { id: workspaceId },
              query: {
                limit: AUDIT_PAGE,
                ...(filters.action ? { action: filters.action } : {}),
                ...(filters.actor ? { actorId: filters.actor } : {}),
                ...auditRange(filters),
                ...(pageParam ? { cursor: pageParam } : {}),
              },
            },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
    // Changing a filter keeps the old rows on screen until the new ones arrive.
    placeholderData: keepPreviousData,
  });
}

export const PROJECT_PICKER_LIMIT = 20;

/**
 * Projects (active and archived: PJ, 2026-12-22) whose name or key matches, searched by the
 * API (a workspace can have more projects than one page). Its own key: the projects pages are infinite queries.
 */
export function useProjectSearch(workspaceId: string, search: string, enabled: boolean) {
  const { api } = useRoot();
  const q = search.trim().slice(0, 100);
  return useQuery({
    queryKey: qk.projects(workspaceId, { picker: true, q }),
    queryFn: async ({ signal }) =>
      readBody(
        projectsPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/projects", {
            params: {
              header: { "X-Tenant-ID": workspaceId },
              query: { limit: PROJECT_PICKER_LIMIT, ...(q ? { q } : {}) },
            },
            signal,
          }),
        ),
      ).data,
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}
