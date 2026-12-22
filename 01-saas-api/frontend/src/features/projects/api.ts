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
  projectMembersResponse,
  projectResponse,
  projectsPageResponse,
  readBody,
  workspaceMembersResponse,
  type Project,
  type ProjectRole,
  type ProjectVisibility,
} from "@/lib/api/responses";
import { retryIdempotentWrite } from "@/lib/api/retry";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

const PAGE_SIZE = 50;

function useApi() {
  return useRouteContext({ from: "__root__" }).api;
}

function tenant(workspaceId: string) {
  return { "X-Tenant-ID": workspaceId };
}

/** What `GET /projects` can narrow the list by. Neither: every project, any status. */
export interface ProjectFilters {
  status?: "ACTIVE" | "ARCHIVED" | undefined;
  /** Part of a name or key (1–100 characters). */
  q?: string | undefined;
}

/** Newest first, 50 a page (keyset cursors), optionally one status and a search. */
export function useProjects(workspaceId: string, filters: ProjectFilters = {}) {
  const api = useApi();
  const query = {
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.q ? { q: filters.q } : {}),
  };
  return useInfiniteQuery({
    // No filters: the same key as before, so every caller without them shares one list.
    queryKey: qk.projects(workspaceId, Object.keys(query).length > 0 ? query : undefined),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        projectsPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/projects", {
            params: {
              header: tenant(workspaceId),
              query: { ...query, limit: PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) },
            },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  });
}

export function useProject(workspaceId: string, projectId: string) {
  const api = useApi();
  return useQuery({
    queryKey: qk.project(workspaceId, projectId),
    queryFn: async ({ signal }) =>
      readBody(
        projectResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/projects/{id}", {
            params: { header: tenant(workspaceId), path: { id: projectId } },
            signal,
          }),
        ),
      ).data.project,
  });
}

/** Everyone in the workspace, for choosing a lead or a project member. */
export function useWorkspaceMembers(workspaceId: string) {
  const api = useApi();
  return useQuery({
    queryKey: qk.members(workspaceId),
    queryFn: async ({ signal }) =>
      readBody(
        workspaceMembersResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tenants/{id}/members", {
            params: { path: { id: workspaceId } },
            signal,
          }),
        ),
      ).data.members,
    staleTime: 60_000,
  });
}

export function useProjectMembers(workspaceId: string, projectId: string) {
  const api = useApi();
  return useQuery({
    queryKey: qk.projectMembers(workspaceId, projectId),
    queryFn: async ({ signal }) =>
      readBody(
        projectMembersResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/projects/{id}/members", {
            params: { header: tenant(workspaceId), path: { id: projectId } },
            signal,
          }),
        ),
      ).data.members,
  });
}

export interface NewProject {
  name: string;
  key: string;
  description?: string;
  visibility: ProjectVisibility;
  leadId?: string;
}

/**
 * One Idempotency-Key per user action (the caller owns it): retries of that action, automatic
 * or not, can't create a second project.
 */
export function useCreateProject(
  workspaceId: string,
  options: Options<Project, { values: NewProject; idempotencyKey: string }>,
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    retry: retryIdempotentWrite,
    ...options,
    mutationFn: async ({ values, idempotencyKey }) =>
      readBody(
        projectResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/projects", {
            params: { header: { ...tenant(workspaceId), "Idempotency-Key": idempotencyKey } },
            body: values,
          }),
        ),
      ).data.project,
    onSuccess: async (project, ...rest) => {
      queryClient.setQueryData(qk.project(workspaceId, project.id), project);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.projects(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: [...qk.w(workspaceId), "summary"] }),
      ]);
      await options.onSuccess?.(project, ...rest);
    },
  });
}

export interface ProjectChanges {
  name?: string;
  description?: string;
  visibility?: ProjectVisibility;
  leadId?: string | null;
}

/** Writes the new project into the cache, so the page and the list agree at once. */
function useProjectSaved(workspaceId: string) {
  const queryClient = useQueryClient();
  return async (project: Project) => {
    queryClient.setQueryData(qk.project(workspaceId, project.id), project);
    await queryClient.invalidateQueries({ queryKey: qk.projects(workspaceId) });
  };
}

export function useUpdateProject(
  workspaceId: string,
  projectId: string,
  options: Options<Project, ProjectChanges>,
) {
  const api = useApi();
  const saved = useProjectSaved(workspaceId);
  return useMutation({
    ...options,
    mutationFn: async (changes) =>
      readBody(
        projectResponse,
        await unwrap<unknown>(
          api.PATCH("/api/v1/projects/{id}", {
            params: { header: tenant(workspaceId), path: { id: projectId } },
            body: changes,
          }),
        ),
      ).data.project,
    onSuccess: async (project, ...rest) => {
      await saved(project);
      await options.onSuccess?.(project, ...rest);
    },
  });
}

/** Archive (`archived: true`) or bring back. */
export function useSetArchived(
  workspaceId: string,
  projectId: string,
  options: Options<Project, { archived: boolean }> = {},
) {
  const api = useApi();
  const saved = useProjectSaved(workspaceId);
  return useMutation({
    ...options,
    mutationFn: async ({ archived }) => {
      const params = { header: tenant(workspaceId), path: { id: projectId } };
      const call = archived
        ? api.POST("/api/v1/projects/{id}/archive", { params })
        : api.POST("/api/v1/projects/{id}/unarchive", { params });
      return readBody(projectResponse, await unwrap<unknown>(call)).data.project;
    },
    onSuccess: async (project, ...rest) => {
      await saved(project);
      await options.onSuccess?.(project, ...rest);
    },
  });
}

/** Moves the project (and its tasks) to the trash for 30 days. */
export function useDeleteProject(
  workspaceId: string,
  projectId: string,
  options: Options<void, void>,
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: async () => {
      await unwrap(
        api.DELETE("/api/v1/projects/{id}", {
          params: { header: tenant(workspaceId), path: { id: projectId } },
        }),
      );
    },
    onSuccess: async (...args) => {
      queryClient.removeQueries({ queryKey: qk.project(workspaceId, projectId) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.projects(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: [...qk.w(workspaceId), "summary"] }),
      ]);
      await options.onSuccess?.(...args);
    },
  });
}

export function useAddProjectMember(
  workspaceId: string,
  projectId: string,
  options: Options<void, { userId: string; role: ProjectRole }>,
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: async (body) => {
      await unwrap(
        api.POST("/api/v1/projects/{id}/members", {
          params: { header: tenant(workspaceId), path: { id: projectId } },
          body,
        }),
      );
    },
    onSuccess: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.projectMembers(workspaceId, projectId) });
      await options.onSuccess?.(...args);
    },
  });
}

export function useRemoveProjectMember(
  workspaceId: string,
  projectId: string,
  options: Options<void, { userId: string }> = {},
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: async ({ userId }) => {
      await unwrap(
        api.DELETE("/api/v1/projects/{id}/members/{userId}", {
          params: { header: tenant(workspaceId), path: { id: projectId, userId } },
        }),
      );
    },
    onSuccess: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.projectMembers(workspaceId, projectId) });
      await options.onSuccess?.(...args);
    },
  });
}
