import { useInfiniteQuery, useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  changePasswordResponse,
  readBody,
  securityEventsPageResponse,
  userProfileResponse,
  type UserProfile,
} from "@/lib/api/responses";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

function useRoot() {
  return useRouteContext({ from: "__root__" });
}

export function useUpdateProfile(options: Options<UserProfile, { fullName: string }>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async (body) =>
      readBody(userProfileResponse, await unwrap<unknown>(api.PATCH("/api/v1/users/me", { body })))
        .data.user,
    onSuccess: async (user, ...rest) => {
      queryClient.setQueryData(qk.me(), user);
      // Names show in member lists, assignees and comments.
      await queryClient.invalidateQueries({ queryKey: ["w"] });
      await options.onSuccess?.(user, ...rest);
    },
  });
}

/**
 * The API signs out every other session and gives this browser a new one: the new refresh
 * cookie arrives with the response, and the new access token goes to the session (and to
 * the other tabs) before anything else runs.
 */
export function useChangePassword(
  options: Options<void, { currentPassword: string; newPassword: string }>,
) {
  const { api, session } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async (body) => {
      const { data } = readBody(
        changePasswordResponse,
        await unwrap<unknown>(api.POST("/api/v1/users/me/change-password", { body })),
      );
      session.setToken(data.accessToken);
    },
  });
}

/** Newest first, 25 a page. */
export function useSecurityEvents() {
  const { api } = useRoot();
  return useInfiniteQuery({
    queryKey: qk.securityEvents(),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        securityEventsPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/users/me/security-events", {
            params: { query: { limit: 25, ...(pageParam ? { cursor: pageParam } : {}) } },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  });
}

/** Erases the account (GDPR). SSO-only accounts send no password. */
export function useDeleteAccount(options: Options<void, { currentPassword?: string }>) {
  const { api } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async (body) => {
      await unwrap(api.POST("/api/v1/users/me/anonymize", { body }));
    },
  });
}
