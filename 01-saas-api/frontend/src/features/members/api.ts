import { useMutation, useQuery, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  invitationCreatedResponse,
  invitationsResponse,
  readBody,
  type WorkspaceRole,
} from "@/lib/api/responses";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

// /tenants/{id} routes take the workspace from the path: no X-Tenant-ID.
function useRoot() {
  return useRouteContext({ from: "__root__" });
}

/** Pending, unexpired invitations, newest first (admins). */
export function useInvitations(workspaceId: string) {
  const { api } = useRoot();
  return useQuery({
    queryKey: qk.invitations(workspaceId),
    queryFn: async ({ signal }) =>
      readBody(
        invitationsResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/tenants/{id}/invitations", {
            params: { path: { id: workspaceId } },
            signal,
          }),
        ),
      ).data.invitations,
  });
}

export interface NewInvitation {
  email: string;
  role: Exclude<WorkspaceRole, "OWNER">;
}

/**
 * Sends an invitation (the backend emails it) and hands the raw token to `reveal`, for
 * "Copy invite link" from component state. Not the mutation's result: the mutation cache
 * keeps results for minutes after the form is gone.
 */
export function useInvite(
  workspaceId: string,
  reveal: (token: string, invitation: NewInvitation) => void,
  options: Options<void, NewInvitation>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async (body) => {
      reveal(
        readBody(
          invitationCreatedResponse,
          await unwrap<unknown>(
            api.POST("/api/v1/tenants/{id}/invitations", {
              params: { path: { id: workspaceId } },
              body,
            }),
          ),
        ).data.inviteToken,
        body,
      );
    },
    onSuccess: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.invitations(workspaceId) });
      await options.onSuccess?.(...args);
    },
  });
}

export function useRevokeInvitation(
  workspaceId: string,
  options: Options<void, { inviteId: string }> = {},
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ inviteId }) => {
      await unwrap(
        api.DELETE("/api/v1/tenants/{id}/invitations/{inviteId}", {
          params: { path: { id: workspaceId, inviteId } },
        }),
      );
    },
    // Also after a failure: "not found" means it was accepted or expired meanwhile.
    onSettled: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.invitations(workspaceId) });
      await options.onSettled?.(...args);
    },
  });
}

/** A new link and a fresh week; the old link stops working. Admins and owners. */
export function useResendInvitation(
  workspaceId: string,
  options: Options<void, { inviteId: string }> = {},
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ inviteId }) => {
      await unwrap(
        api.POST("/api/v1/tenants/{id}/invitations/{inviteId}/resend", {
          params: { path: { id: workspaceId, inviteId } },
        }),
      );
    },
    onSettled: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.invitations(workspaceId) });
      await options.onSettled?.(...args);
    },
  });
}

/** Owners only. Changing your own role changes what you can do: the role is refetched. */
export function useChangeRole(
  workspaceId: string,
  options: Options<void, { userId: string; role: WorkspaceRole; self: boolean }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ userId, role }) => {
      await unwrap(
        api.PATCH("/api/v1/tenants/{id}/members/{userId}", {
          params: { path: { id: workspaceId, userId } },
          body: { role },
        }),
      );
    },
    onSuccess: async (data, vars, ...rest) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.members(workspaceId) }),
        vars.self ? queryClient.invalidateQueries({ queryKey: qk.workspaces() }) : undefined,
      ]);
      await options.onSuccess?.(data, vars, ...rest);
    },
  });
}

/** Owners remove anyone; anyone removes themselves to leave (the caller moves on). */
export function useRemoveMember(
  workspaceId: string,
  options: Options<void, { userId: string; self: boolean }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ userId }) => {
      await unwrap(
        api.DELETE("/api/v1/tenants/{id}/members/{userId}", {
          params: { path: { id: workspaceId, userId } },
        }),
      );
    },
    onSuccess: async (data, vars, ...rest) => {
      if (!vars.self) await queryClient.invalidateQueries({ queryKey: qk.members(workspaceId) });
      await options.onSuccess?.(data, vars, ...rest);
    },
  });
}

/** The new owner becomes OWNER and the current owner ADMIN, in one step. */
export function useTransferOwnership(
  workspaceId: string,
  options: Options<void, { newOwnerId: string }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ newOwnerId }) => {
      await unwrap(
        api.POST("/api/v1/tenants/{id}/transfer-ownership", {
          params: { path: { id: workspaceId } },
          body: { newOwnerId },
        }),
      );
    },
    onSuccess: async (...args) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.members(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: qk.workspaces() }),
      ]);
      await options.onSuccess?.(...args);
    },
  });
}
