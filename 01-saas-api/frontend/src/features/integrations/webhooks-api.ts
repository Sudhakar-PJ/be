import { useInfiniteQuery, useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import { retryIdempotentWrite } from "@/lib/api/retry";
import type { ApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import {
  readBody,
  webhookDeliveriesPageResponse,
  webhookResponse,
  webhooksPageResponse,
  webhookWithSecretResponse,
  type Webhook,
  type WebhookEvent,
} from "@/lib/api/responses";

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

function useRoot() {
  return useRouteContext({ from: "__root__" });
}

const tenant = (workspaceId: string) => ({ "X-Tenant-ID": workspaceId });

export function useWebhooks(workspaceId: string) {
  const { api } = useRoot();
  return useInfiniteQuery({
    queryKey: qk.webhooks(workspaceId),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        webhooksPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/webhooks", {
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

/** Newest first, 20 a page. */
export function useDeliveries(workspaceId: string, webhookId: string) {
  const { api } = useRoot();
  return useInfiniteQuery({
    queryKey: qk.webhookDeliveries(workspaceId, webhookId),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      readBody(
        webhookDeliveriesPageResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/webhooks/{id}/deliveries", {
            params: {
              header: tenant(workspaceId),
              path: { id: webhookId },
              query: { limit: 20, ...(pageParam ? { cursor: pageParam } : {}) },
            },
            signal,
          }),
        ),
      ).data,
    getNextPageParam: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  });
}

export interface WebhookInput {
  url: string;
  events: WebhookEvent[];
}

/*
 * Create and rotate hand the signing secret to `reveal`, outside the mutation's result (the
 * mutation cache keeps results for minutes). One Idempotency-Key per dialog opening on
 * create; the API keeps only the outcome, never the secret, so a retry of a create that
 * succeeded answers 409 IDEMPOTENT_REPLAY_SECRET_WITHHELD.
 */
export function useCreateWebhook(
  workspaceId: string,
  reveal: (secret: string) => void,
  options: Options<Webhook, { values: WebhookInput; idempotencyKey: string }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    retry: retryIdempotentWrite,
    ...options,
    mutationFn: async ({ values, idempotencyKey }) => {
      const { secret, ...webhook } = readBody(
        webhookWithSecretResponse,
        await unwrap<unknown>(
          api.POST("/api/v1/webhooks", {
            params: { header: { ...tenant(workspaceId), "Idempotency-Key": idempotencyKey } },
            body: values,
          }),
        ),
      ).data.subscription;
      reveal(secret);
      return webhook;
    },
    onSuccess: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.webhooks(workspaceId) });
      await options.onSuccess?.(...args);
    },
    onError: async (...args) => {
      // It was created: list it, so it can be found (and revoked or rotated).
      if (args[0].code === "IDEMPOTENT_REPLAY_SECRET_WITHHELD") {
        await queryClient.invalidateQueries({ queryKey: qk.webhooks(workspaceId) });
      }
      await options.onError?.(...args);
    },
  });
}

export function useRotateSecret(
  workspaceId: string,
  reveal: (secret: string) => void,
  options: Options<void, Webhook>,
) {
  const { api } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ id }) => {
      reveal(
        readBody(
          webhookWithSecretResponse,
          await unwrap<unknown>(
            api.POST("/api/v1/webhooks/{id}/rotate-secret", {
              params: { header: tenant(workspaceId), path: { id } },
            }),
          ),
        ).data.subscription.secret,
      );
    },
  });
}

export type WebhookChanges = Partial<WebhookInput> & { isActive?: boolean };

export function useUpdateWebhook(
  workspaceId: string,
  options: Options<Webhook, { id: string; changes: WebhookChanges }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ id, changes }) =>
      readBody(
        webhookResponse,
        await unwrap<unknown>(
          api.PATCH("/api/v1/webhooks/{id}", {
            params: { header: tenant(workspaceId), path: { id } },
            body: changes,
          }),
        ),
      ).data.subscription,
    onSettled: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.webhooks(workspaceId) });
      await options.onSettled?.(...args);
    },
  });
}

export function useDeleteWebhook(workspaceId: string, options: Options<void, Webhook>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ id }) => {
      await unwrap(
        api.DELETE("/api/v1/webhooks/{id}", {
          params: { header: tenant(workspaceId), path: { id } },
        }),
      );
    },
    onSettled: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: qk.webhooks(workspaceId) });
      await options.onSettled?.(...args);
    },
  });
}
