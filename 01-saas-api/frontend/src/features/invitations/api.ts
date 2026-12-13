import { useMutation, useQuery, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import {
  invitationAcceptedResponse,
  invitationPreviewResponse,
  readBody,
} from "@/lib/api/responses";

/*
 * The invitation token is a bearer secret. It stays out of the Query cache: the preview is
 * keyed by a one-way fingerprint, and the accept mutation is dropped as soon as it settles.
 */

/** A short one-way fingerprint (FNV-1a), so the cache key never holds the token itself. */
function fingerprint(token: string): string {
  let h = 2166136261;
  for (let i = 0; i < token.length; i += 1) h = Math.imul(h ^ token.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function useInvitationPreview(token: string) {
  const { api } = useRouteContext({ from: "__root__" });
  return useQuery({
    queryKey: ["invitation", fingerprint(token)],
    // Public: works signed out (the client's default runs queries only while signed in).
    enabled: true,
    queryFn: async () =>
      readBody(
        invitationPreviewResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/invitations/{token}", { params: { path: { token } } }),
        ),
      ).data.invitation,
    staleTime: Infinity,
    gcTime: 0,
  });
}

export type AcceptedInvitation = ReturnType<typeof invitationAcceptedResponse.parse>["data"];

export function useAcceptInvitation(
  options: Omit<
    UseMutationOptions<AcceptedInvitation, ApiProblem, { token: string }>,
    "mutationFn" | "mutationKey"
  >,
) {
  const { api } = useRouteContext({ from: "__root__" });
  return useMutation({
    gcTime: 0,
    ...options,
    mutationFn: async ({ token }) =>
      readBody(
        invitationAcceptedResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/invitations/{token}/accept", { params: { path: { token } } }),
        ),
      ).data,
  });
}
