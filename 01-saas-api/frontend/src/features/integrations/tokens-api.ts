import { useInfiniteQuery, useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import { retryIdempotentWrite } from "@/lib/api/retry";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  patCreatedResponse,
  patsPageResponse,
  readBody,
  type Pat,
  type NewPatScope,
} from "@/lib/api/responses";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

function useRoot() {
  return useRouteContext({ from: "__root__" });
}

const tenant = (workspaceId: string) => ({ "X-Tenant-ID": workspaceId });

/** Newest first, 50 a page. Admins get everyone's tokens, revoked ones included. */
export function usePats(workspaceId: string) {
  const { api } = useRoot();
  return useInfiniteQuery({
    queryKey: qk.pats(workspaceId),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        patsPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/pats", {
            params: {
              header: tenant(workspaceId),
              query: { limit: 50, ...(pageParam ? { cursor: pageParam } : {}) },
            },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  });
}

export interface NewPat {
  name: string;
  scopes: NewPatScope[];
  expiresAt: string | null;
}

/**
 * Creates a token and hands the raw token to `reveal`, outside the mutation's result: the
 * mutation cache keeps results for minutes after the dialog closes. One Idempotency-Key per
 * dialog opening: a retry can't make a second token. The API keeps only the outcome, never
 * the token, so a retry of a create that succeeded answers 409
 * IDEMPOTENT_REPLAY_SECRET_WITHHELD.
 */
export function useCreatePat(
  workspaceId: string,
  reveal: (rawToken: string) => void,
  options: Options<Pat, { values: NewPat; idempotencyKey: string }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    retry: retryIdempotentWrite,
    ...options,
    mutationFn: async ({ values, idempotencyKey }) => {
      const { rawToken, ...pat } = readBody(
        patCreatedResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/pats", {
            params: { header: { ...tenant(workspaceId), "Idempotency-Key": idempotencyKey } },
            body: values,
          }),
        ),
      ).data.pat;
      reveal(rawToken);
      return pat;
    },
    onSuccess: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.pats(workspaceId) });
      await options.onSuccess?.(...args);
    },
    onError: async (...args) => {
      // It was created: list it, so it can be found (and revoked or rotated).
      if (args[0].code === "IDEMPOTENT_REPLAY_SECRET_WITHHELD") {
        await queryClient.invalidateQueries({ queryKey: qk.pats(workspaceId) });
      }
      await options.onError?.(...args);
    },
  });
}

export function useRevokePat(workspaceId: string, options: Options<void, Pat>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ id }) => {
      await unwrap(
        api.DELETE("/api/v1/pats/{id}", {
          params: { header: tenant(workspaceId), path: { id } },
        }),
      );
    },
    // Also after a failure: "not found" means someone else revoked it.
    onSettled: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.pats(workspaceId) });
      await options.onSettled?.(...args);
    },
  });
}
