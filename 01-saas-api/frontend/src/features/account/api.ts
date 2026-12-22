import {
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
  changePasswordResponse,
  readBody,
  securityEventsPageResponse,
  userProfileResponse,
  type UserProfile,
} from "@/lib/api/responses";

import {
  backupCodesResponse,
  pendingEmailResponse,
  revokedOthersResponse,
  sessionsResponse,
  totpSetupResponse,
} from "./schemas";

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

/*
 * Phase 2: sessions, two-step verification, email change.
 *
 * Mutations that carry a password or return a secret use `SECRETS`: they leave the mutation
 * cache as soon as their dialog lets go of them, instead of after the default 5 minutes.
 * Secrets never come back as a mutation's result: they go to a `reveal` callback that puts
 * them in component state.
 */
const SECRETS = { gcTime: 0 } as const;

/** Account keys that only this feature uses. Under ["me"]: sign-out drops them with the rest. */
export const accountKeys = {
  sessions: () => ["me", "sessions"] as const,
};

/** Current session first, then most recently active. */
export function useSessions() {
  const { api } = useRoot();
  return useQuery({
    queryKey: accountKeys.sessions(),
    queryFn: async ({ signal }) => {
      const { sessions } = readBody(
        sessionsResponse,
        await unwrap<unknown>(api.GET("/api/v1/users/me/sessions", { signal })),
      ).data;
      return [...sessions].sort((a, b) => Number(b.current) - Number(a.current));
    },
  });
}

export function useRevokeSession(options: Options<void, { id: string }>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async ({ id }) => {
      await unwrap(api.DELETE("/api/v1/users/me/sessions/{id}", { params: { path: { id } } }));
    },
    onSettled: async (...args) => {
      // Gone either way: signed out now, or already ended (SESSION_NOT_FOUND).
      await queryClient.invalidateQueries({ queryKey: accountKeys.sessions() });
      await options.onSettled?.(...args);
    },
  });
}

/** Keeps this browser's session (the API tells it apart by the access token's `sid`). */
export function useRevokeOtherSessions(options: Options<number, void>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...options,
    mutationFn: async () =>
      readBody(
        revokedOthersResponse,
        await unwrap<unknown>(api.DELETE("/api/v1/users/me/sessions/other", {})),
      ).data.revokedCount,
    onSettled: async (...args) => {
      await queryClient.invalidateQueries({ queryKey: accountKeys.sessions() });
      await options.onSettled?.(...args);
    },
  });
}

export interface TotpSecret {
  secret: string;
  otpauthUri: string;
}

/** Step 1 of turning two-step verification on: a new secret for the authenticator app. */
export function useSetupTotp(
  /** Also gets the request's body: the next steps send the same password again. */
  reveal: (secret: TotpSecret, sent: { currentPassword?: string }) => void,
  options: Options<void, { currentPassword?: string }>,
) {
  const { api } = useRoot();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      reveal(
        readBody(
          totpSetupResponse,
          await unwrap<unknown>(api.POST("/api/v1/auth/mfa/totp/setup", { body })),
        ).data,
        body,
      );
    },
  });
}

/**
 * Applies a change to the cached profile straight away, then refetches it: the API has the
 * last word (the backup-code count, the pending address).
 */
function patchMe(queryClient: QueryClient, patch: Partial<UserProfile>) {
  queryClient.setQueryData<UserProfile>(qk.me(), (me) => (me ? { ...me, ...patch } : me));
  void queryClient.invalidateQueries({ queryKey: qk.me(), exact: true });
}

/** On: no backup codes until they're made. Off: no count at all. */
function setMfaEnabled(queryClient: QueryClient, mfaEnabled: boolean) {
  patchMe(queryClient, { mfaEnabled, backupCodesRemaining: mfaEnabled ? 0 : null });
}

/** Step 2: a code from the app proves it's set up; from then on sign-in asks for one. */
export function useEnableTotp(options: Options<void, { code: string; currentPassword?: string }>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      await unwrap(api.POST("/api/v1/auth/mfa/totp/enable", { body }));
      setMfaEnabled(queryClient, true);
    },
  });
}

/** New backup codes; the old ones stop working. The codes go to `reveal`. */
export function useGenerateBackupCodes(
  reveal: (codes: string[]) => void,
  options: Options<void, { currentPassword?: string }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      const codes = readBody(
        backupCodesResponse,
        await unwrap<unknown>(api.POST("/api/v1/auth/mfa/backup-codes/generate", { body })),
      ).data.backupCodes;
      patchMe(queryClient, { backupCodesRemaining: codes.length });
      reveal(codes);
    },
  });
}

/**
 * Needs a code from the app, and the password. Single sign-on accounts send no password: a
 * recent sign-in counts instead (REAUTH_REQUIRED when it's too old).
 */
export function useDisableTotp(options: Options<void, { password?: string; code: string }>) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      await unwrap(api.POST("/api/v1/auth/mfa/totp/disable", { body }));
      setMfaEnabled(queryClient, false);
    },
  });
}

/** Sends a confirmation link to the new address. Nothing changes until it's used. */
export function useChangeEmail(
  options: Options<string, { newEmail: string; currentPassword?: string }>,
) {
  const { api, queryClient } = useRoot();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) =>
      readBody(
        pendingEmailResponse,
        await unwrap<unknown>(api.POST("/api/v1/users/me/email", { body })),
      ).data.pendingEmail,
    onSuccess: async (pendingEmail, ...rest) => {
      // The profile carries it from now on, on every device and after a reload.
      patchMe(queryClient, { pendingEmail });
      await options.onSuccess?.(pendingEmail, ...rest);
    },
  });
}

/**
 * The link from the email (public: works signed in or not). The API then retires every
 * access token of the account, so a signed-in browser gets a new one straight away (the
 * session survives; the refresh also brings the profile with the new address).
 */
export function useConfirmEmailChange(options: Options<void, { token: string }>) {
  const { api, session } = useRoot();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      await unwrap(api.POST("/api/v1/auth/email-change/confirm", { body }));
      if (session.getState().status === "signed-in") {
        // A failure here only means the next request refreshes; the change is done.
        await session.refresh(session.getAccessToken()).catch(() => null);
      }
    },
  });
}
