import { useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { loginResponse, mfaVerifyResponse, readBody, signupResponse } from "@/lib/api/responses";

import type { EmailValues, LoginValues, SignupValues } from "./schemas";

/*
 * Auth calls. Each hook takes the caller's onError (forms map it onto their fields; having
 * one also tells the central handler not to toast). A session from the server goes straight
 * into the session manager, whose change re-runs the route guards: the public pages then
 * send the user on to where they were going.
 */

type Options<TData, TVars> = Omit<
  UseMutationOptions<TData, ApiProblem, TVars>,
  "mutationFn" | "mutationKey"
>;

/**
 * Their variables hold passwords, MFA challenges and emailed tokens: drop each mutation from
 * the cache as soon as its form unmounts, instead of the default 5 minutes.
 */
const SECRETS = { gcTime: 0 } as const;

function useAuthContext() {
  const { api, session } = useRouteContext({ from: "__root__" });
  return { api, session };
}

export type LoginOutcome = { kind: "signed-in" } | { kind: "mfa"; mfaToken: string };

export function useLogin(options: Options<LoginOutcome, LoginValues>) {
  const { api, session } = useAuthContext();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body: LoginValues): Promise<LoginOutcome> => {
      const { data } = readBody(
        loginResponse,
        await unwrap<unknown>(api.POST("/api/v1/auth/login", { body })),
      );
      if ("mfaRequired" in data) return { kind: "mfa", mfaToken: data.mfaToken };
      session.setToken(data.accessToken);
      return { kind: "signed-in" };
    },
  });
}

export type MfaCode = { totpCode: string } | { backupCode: string };

export function useVerifyMfa(options: Options<void, { mfaToken: string; code: MfaCode }>) {
  const { api, session } = useAuthContext();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async ({ mfaToken, code }) => {
      const body = { mfaToken, ...code };
      const { data } = readBody(
        mfaVerifyResponse,
        await unwrap<unknown>(api.POST("/api/v1/auth/mfa/verify", { body })),
      );
      session.setToken(data.accessToken);
    },
  });
}

export function useSignup(options: Options<void, SignupValues>) {
  const { api, session } = useAuthContext();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      const { data } = readBody(
        signupResponse,
        await unwrap<unknown>(api.POST("/api/v1/auth/signup", { body })),
      );
      session.setToken(data.accessToken);
    },
  });
}

/** Always succeeds for a well-formed email: the server never says whether an account exists. */
export function useForgotPassword(options: Options<void, EmailValues>) {
  const { api } = useAuthContext();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      await unwrap<unknown>(api.POST("/api/v1/auth/forgot-password", { body }));
    },
  });
}

/** Same: a generic success, whether or not the address has an unverified account. */
export function useResendVerification(options: Options<void, EmailValues>) {
  const { api } = useAuthContext();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      await unwrap<unknown>(api.POST("/api/v1/auth/resend-verification", { body }));
    },
  });
}

/**
 * The server revokes every session of the account and clears this browser's cookie. The
 * local sign-out follows, so this tab (and the others) don't keep a token the server
 * already refuses.
 */
export function useResetPassword(options: Options<void, { token: string; newPassword: string }>) {
  const { api, session } = useAuthContext();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      await unwrap<unknown>(api.POST("/api/v1/auth/reset-password", { body }));
      if (session.getState().status === "signed-in") await session.logout();
    },
  });
}

export function useVerifyEmail(options: Options<void, { token: string }>) {
  const { api } = useAuthContext();
  return useMutation({
    ...SECRETS,
    ...options,
    mutationFn: async (body) => {
      await unwrap<unknown>(api.POST("/api/v1/auth/verify-email", { body }));
    },
  });
}
