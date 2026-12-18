import { useInfiniteQuery, useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  patCreatedResponse,
  patsPageResponse,
  readBody,
  type Pat,
  type PatScope,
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
  scopes: PatScope[];
  expiresAt: string | null;
}

/**
 * Creates a token and hands the raw token to `reveal`, outside the mutation's result: the
 * mutation cache keeps results for minutes after the dialog closes. No Idempotency-Key: the
 * API caches a keyed response, raw token included, for 24 hours.
 */
export function useCreatePat(
  workspaceId: string,
  reveal: (rawToken: string) => void,
  options: Options<Pat, NewPat>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async (body) => {
      const { rawToken, ...pat } = readBody(
        patCreatedResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/pats", { params: { header: tenant(workspaceId) }, body }),
        ),
      ).data.pat;
      reveal(rawToken);
      return pat;
    },
    onSuccess: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.pats(workspaceId) });
      await options.onSuccess?.(...args);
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
