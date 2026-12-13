import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

import { isApiProblem, type ApiProblem } from "./api/problem";
import { retryDelayMs, retryRead } from "./api/retry";
import type { Session } from "./api/session";

export interface ProblemSource {
  source: "query" | "mutation";
  /** The mutation has its own onError (e.g. a form mapping field errors): don't toast. */
  handledLocally: boolean;
}

export interface QueryClientOptions {
  /**
   * Every problem a query or mutation ends with, after retries. The app shell routes the
   * central cases (workspace policy, workspace lost) from here: see classifyProblem.
   */
  onProblem?: (problem: ApiProblem, from: ProblemSource) => void;
}

export function createQueryClient(session: Session, options: QueryClientOptions = {}) {
  const queryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error) => {
        if (isApiProblem(error)) {
          options.onProblem?.(error, { source: "query", handledLocally: false });
        }
      },
    }),
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        if (isApiProblem(error)) {
          const handledLocally = mutation.options.onError !== undefined;
          options.onProblem?.(error, { source: "mutation", handledLocally });
        }
      },
    }),
    defaultOptions: {
      queries: {
        // Only while signed in. During a sign-out the cache is cleared while components are
        // still mounted, and their queries would otherwise refetch straight back into it.
        // Queries for signed-out pages (an invitation preview) pass `enabled: true`.
        enabled: () => session.getState().status === "signed-in",
        retry: retryRead,
        retryDelay: retryDelayMs,
        staleTime: 30_000,
      },
      // Writes retry only when they carry an Idempotency-Key: opt in per mutation with
      // retryIdempotentWrite.
      mutations: { retry: false },
    },
  });

  // Signing out, any kind, drops every cached response: nothing from the last user stays.
  let wasSignedOut = session.getState().status === "signed-out";
  session.subscribe(() => {
    const signedOut = session.getState().status === "signed-out";
    if (signedOut && !wasSignedOut) queryClient.clear();
    wasSignedOut = signedOut;
  });

  return queryClient;
}
