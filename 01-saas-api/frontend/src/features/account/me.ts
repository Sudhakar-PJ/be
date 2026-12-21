import { queryOptions, useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { useSessionState } from "@/hooks/use-session-state";
import { unwrap, type createApiClient } from "@/lib/api/client";
import { qk } from "@/lib/api/query-keys";
import { readBody, userProfileResponse, type UserProfile } from "@/lib/api/responses";

export type Me = UserProfile;

/** The signed-in user. Also loaded by the `_app` guard before signed-in pages are drawn. */
export function meQuery(api: ReturnType<typeof createApiClient>) {
  return queryOptions({
    queryKey: qk.me(),
    queryFn: async () =>
      readBody(userProfileResponse, await unwrap<unknown>(api.GET("/api/v1/users/me"))).data.user,
    staleTime: 5 * 60_000,
  });
}

export function useMe({ refetchOnFocus = false }: { refetchOnFocus?: boolean } = {}) {
  const { api } = useRouteContext({ from: "__root__" });
  // Only while signed in: during sign-out the menu is still mounted for a moment, and the
  // cleared query must not refetch without a token.
  const signedIn = useSessionState().status === "signed-in";
  return useQuery({
    ...meQuery(api),
    enabled: signedIn,
    // For pages waiting on a change made elsewhere, such as confirming the email in another tab.
    ...(refetchOnFocus ? { refetchOnWindowFocus: "always" as const } : {}),
  });
}
