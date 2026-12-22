import { useMutation } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";

import type { ApiClient } from "@/app/create-app";
import { unwrap } from "@/lib/api/client";
import type { ApiProblem } from "@/lib/api/problem";
import { readBody } from "@/lib/api/responses";
import { safeReturnTo } from "@/lib/safe-return-to";

/*
 * Single sign-on (OIDC). The backend runs the whole exchange: the app asks it where to send
 * the browser, the identity provider sends the browser back to the API, and the API (with
 * OIDC_CALLBACK_REDIRECT=true) answers with a 303 to /sso/callback, the outcome in the
 * fragment. No token ever passes through the app's URL: a session arrives as the refresh
 * cookie, a second step as a short-lived MFA challenge.
 */

/** The providers the backend knows. Which are switched on is a deployment setting. */
export const SSO_PROVIDERS = {
  google: { label: "Google" },
  microsoft: { label: "Microsoft" },
} as const;

export type SsoProvider = keyof typeof SSO_PROVIDERS;

const ssoProvidersResponse = z.object({
  status: z.literal("success"),
  data: z.object({ providers: z.array(z.string()) }),
});

/** Only the providers this app has a button for, in its order, once each. */
export function knownProviders(names: readonly string[]): SsoProvider[] {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return (Object.keys(SSO_PROVIDERS) as SsoProvider[]).filter((name) => wanted.has(name));
}

interface ProvidersLoad {
  promise: Promise<SsoProvider[]>;
  /** Set once the promise settles, for a first render that already has the list. */
  value?: SsoProvider[];
}

const loaded = new WeakMap<ApiClient, ProvidersLoad>();

/**
 * GET /auth/oidc: the providers the API has credentials for. Configuration, so it changes
 * only with a deploy: one request per page load (per API client), however many guards and
 * components ask, and the API lets the browser cache it for 5 minutes. Kept out of the Query
 * cache on purpose: that cache is wiped at every sign-out, and this isn't anyone's data.
 * A failure counts as "no providers": no buttons, no toast, no second try until a reload.
 */
export function loadSsoProviders(api: ApiClient): Promise<SsoProvider[]> {
  let load = loaded.get(api);
  if (!load) {
    const entry: ProvidersLoad = {
      promise: unwrap<unknown>(api.GET("/api/v1/auth/oidc"))
        .then((body) => knownProviders(readBody(ssoProvidersResponse, body).data.providers))
        .catch((): SsoProvider[] => [])
        .then((providers) => {
          entry.value = providers;
          return providers;
        }),
    };
    load = entry;
    loaded.set(api, load);
  }
  return load.promise;
}

/** Longest a sign-in or sign-up page waits for the list before painting without it. */
const PRELOAD_WAIT_MS = 1500;

/**
 * For the public layout's guard: starts the request now, alongside the session check, and
 * returns a function that waits for it (at most PRELOAD_WAIT_MS). With the list there at
 * first paint, the buttons don't push the page down a moment later.
 */
export function preloadSsoProviders(api: ApiClient): () => Promise<void> {
  const pending = loadSsoProviders(api);
  return async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PRELOAD_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
  };
}

/** The providers to offer: none while loading or if the list couldn't be read. */
export function useSsoProviders(): SsoProvider[] {
  const { api } = useRouteContext({ from: "__root__" });
  const [providers, setProviders] = useState<SsoProvider[]>(() => loaded.get(api)?.value ?? []);
  useEffect(() => {
    let live = true;
    void loadSsoProviders(api).then((list) => {
      if (live) setProviders(list);
    });
    return () => {
      live = false;
    };
  }, [api]);
  return providers;
}

// ---------------------------------------------------------------------------------------
// Where to go after signing in. The trip through the identity provider loses the page's
// state, so the sign-in page's ?returnTo= waits in sessionStorage (this tab only). It is a
// path, never a token, and it is checked again with safeReturnTo before it is used.

const RETURN_TO_KEY = "docket-sso-return-to";

function rememberReturnTo(returnTo: string | undefined) {
  try {
    if (returnTo) sessionStorage.setItem(RETURN_TO_KEY, safeReturnTo(returnTo));
    else sessionStorage.removeItem(RETURN_TO_KEY);
  } catch {
    // Storage switched off: the user lands on the home page instead.
  }
}

/** The page to open after an SSO sign-in (read once: it is removed). */
export function takeSsoReturnTo(): string {
  try {
    const stored = sessionStorage.getItem(RETURN_TO_KEY);
    sessionStorage.removeItem(RETURN_TO_KEY);
    return safeReturnTo(stored);
  } catch {
    return "/";
  }
}

// ---------------------------------------------------------------------------------------
// Starting a sign-in.

/**
 * The provider's sign-in page, if the address is one the browser may be sent to. It comes
 * from our own API, but a navigation to `javascript:` or `data:` would run in this origin,
 * so only http(s) passes (http only for a local test provider).
 */
export function safeAuthorizationUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"))
    return url.toString();
  return null;
}

// An address the browser may not be sent to fails like any body that breaks the contract.
const ssoStartResponse = z.object({
  status: z.literal("success"),
  data: z.object({
    authorizationUrl: z.string().transform((raw, ctx) => {
      const safe = safeAuthorizationUrl(raw);
      if (safe === null) {
        ctx.addIssue({ code: "custom", message: "Not an http(s) address" });
        return z.NEVER;
      }
      return safe;
    }),
  }),
});

/** Leaves the app for the provider's page. A function so tests can replace it. */
export const browser = {
  assign(url: string) {
    window.location.assign(url);
  },
};

/**
 * Asks the API to start a sign-in (it sets the `oidc_state` cookie that binds the flow to
 * this browser), then sends the browser to the provider. Stays pending while the page
 * unloads, so the button keeps its spinner.
 */
interface StartSso {
  provider: SsoProvider;
  /** The sign-in page's ?returnTo=, to come back to afterwards. */
  returnTo?: string | undefined;
}

export function useStartSso(options: { onError: (error: ApiProblem) => void }) {
  const { api } = useRouteContext({ from: "__root__" });
  return useMutation<unknown, ApiProblem, StartSso>({
    gcTime: 0,
    onError: options.onError,
    mutationFn: async ({ provider, returnTo }): Promise<never> => {
      const { data } = readBody(
        ssoStartResponse,
        await unwrap<unknown>(
          api.GET("/api/v1/auth/oidc/{provider}", { params: { path: { provider } } }),
        ),
      );
      rememberReturnTo(returnTo);
      browser.assign(data.authorizationUrl);
      // Never settles: the page is going away.
      return new Promise<never>(() => undefined);
    },
  });
}

// ---------------------------------------------------------------------------------------
// The way back: /sso/callback#status=signed-in | #mfaToken=… | #error=CODE

export type SsoOutcome =
  | { kind: "signed-in" }
  | { kind: "mfa"; mfaToken: string }
  | { kind: "error"; code: string }
  /** No usable fragment: a reload, a bookmark, or a hand-typed address. */
  | { kind: "none" };

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Problem codes are SCREAMING_SNAKE: anything else in a URL is not one of ours. */
export function isProblemCode(value: unknown): value is string {
  return typeof value === "string" && CODE.test(value);
}

/** Reads the callback's fragment (with or without the leading #). Pure: no side effects. */
export function parseSsoFragment(hash: string): SsoOutcome {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const mfaToken = params.get("mfaToken");
  if (mfaToken && mfaToken.length <= 4096) return { kind: "mfa", mfaToken };
  if (params.get("status") === "signed-in") return { kind: "signed-in" };
  const error = params.get("error");
  if (error !== null) return { kind: "error", code: isProblemCode(error) ? error : "UNKNOWN" };
  return { kind: "none" };
}

/** The account's email from an MFA challenge (a JWT): shown, never trusted. */
export function readChallengeEmail(mfaToken: string): string | null {
  const payload = mfaToken.split(".")[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const email: unknown = (JSON.parse(json) as Record<string, unknown>).email;
    return typeof email === "string" && email.length <= 320 ? email : null;
  } catch {
    return null;
  }
}

/** The callback said signed in, but the refresh found no session: the cookie didn't stick. */
export const SSO_NO_SESSION = "SSO_NO_SESSION";

const TRY_AGAIN =
  "Single sign-on didn't finish. Try again, or sign in with your email and password.";
const RESTART = "Single sign-on took too long, or was started in another browser. Try again.";

/** What the sign-in page says for an SSO failure, by problem code. */
const SSO_ERRORS: Record<string, string> = {
  OIDC_STATE_MISMATCH: RESTART,
  OIDC_INVALID_STATE: RESTART,
  OIDC_MISSING_PARAMS: RESTART,
  OIDC_INVALID_NONCE: RESTART,
  OIDC_EMAIL_NOT_VERIFIED:
    "Your email address isn't verified with that provider. Verify it there, then try again.",
  OIDC_MISSING_EMAIL:
    "That provider didn't share your email address, which Docket needs to sign you in.",
  OIDC_PROVIDER_NOT_CONFIGURED: "That sign-in option isn't available. Use another way to sign in.",
  RATE_LIMIT_EXCEEDED:
    "Too many sign-in attempts from this network. Wait a minute, then try again.",
  [SSO_NO_SESSION]:
    "You signed in with single sign-on, but this browser didn't keep the session. Allow cookies for Docket, then try again.",
  // The second step after SSO, when its challenge is spent: start over (no password needed).
  MFA_TOKEN_EXPIRED: "Sign-in timed out. Sign in again.",
  INVALID_MFA_TOKEN: "Sign-in timed out. Sign in again.",
  MFA_TOKEN_USED: "That sign-in attempt was already used. Sign in again.",
  MFA_TOKEN_LOCKED: "Too many incorrect codes. Sign in again to get new attempts.",
  MFA_NOT_ENABLED: "Two-step verification was turned off for this account. Sign in again.",
};

export function ssoErrorMessage(code: string): string {
  return SSO_ERRORS[code] ?? TRY_AGAIN;
}
