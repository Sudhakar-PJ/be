// The signed-in session: the access token (memory only), refresh, and cross-tab sync.
//
// Refresh rotation is single-use on the server: presenting a refresh cookie that was already
// rotated, or two refreshes racing, returns TOKEN_REUSE_DETECTED and revokes the whole session
// family. Everything here exists to make sure only one refresh runs at a time, in this tab
// (a shared promise) and across tabs (a Web Lock), and that a tab reuses a token another tab
// already got instead of rotating again.

import { apiUrl } from "./base";
import { readTokenExpiry } from "./jwt";
import { ApiProblem, isApiProblem, networkProblem, problemFromBody, readProblem } from "./problem";

/** Why the user is signed out: decides what the app shows next. */
export type SignedOutReason =
  /** Page load found no session: plain login page. */
  | "boot"
  /** The user signed out, here or in another tab. */
  | "logout"
  /** The server ended the session (revoked, expired, reused token): "session ended" notice. */
  | "ended";

export type SessionState =
  /** Booting, or boot couldn't reach the server (`bootError`): show a retry state. */
  | { status: "unknown"; bootError: ApiProblem | null }
  | { status: "signed-in" }
  | { status: "signed-out"; reason: SignedOutReason };

type ChannelMessage =
  { type: "token"; token: string } | { type: "signed-out"; reason: "logout" | "ended" };

export interface Session {
  getState: () => SessionState;
  /** For useSyncExternalStore. Returns the unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
  /** For the API client only. Never put it in React state, the Query cache or storage. */
  getAccessToken(): string | null;
  /** After login, MFA verify or the SSO callback. Shares the token with other tabs. */
  setToken(token: string): void;
  /**
   * Gets a new access token, or null if the server ended the session (then the session is
   * already signed out). Throws an ApiProblem when the server can't be reached or is busy
   * (network, 429, 503): the session is kept.
   * @param failedToken the token a request was just rejected with, so a fresher one that
   *   another tab shared can be reused instead of rotating again.
   */
  refresh(failedToken?: string | null): Promise<string | null>;
  /** Page load: one refresh to find out whether there is a session. */
  boot(): Promise<void>;
  /** Server first (revokes the cookie, denylists the token), then local. Never throws. */
  logout(): Promise<void>;
  /** The server ended the session: clear everything here and in other tabs. */
  endSession(): void;
  /**
   * Called with the `data` of every successful refresh in this tab (it carries the user's
   * profile), before the refresh resolves. Returns the unsubscribe function.
   */
  onRefreshed(listener: (data: unknown) => void): () => void;
  /** Tests: stop timers and listeners. */
  dispose(): void;
}

export interface SessionOptions {
  /** BroadcastChannel name shared by the app's tabs. Tests use their own. */
  channelName?: string;
  /** Web Lock name shared by the app's tabs. Tests use their own. */
  lockName?: string;
}

/** Refresh this long before the token expires. */
const REFRESH_EARLY_MS = 2 * 60_000;
/** Never schedule a refresh sooner than this (a token that is already nearly expired). */
const MIN_REFRESH_DELAY_MS = 5_000;

function parseMessage(data: unknown): ChannelMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.type === "token" && typeof message.token === "string") {
    return { type: "token", token: message.token };
  }
  if (
    message.type === "signed-out" &&
    (message.reason === "logout" || message.reason === "ended")
  ) {
    return { type: "signed-out", reason: message.reason };
  }
  return null;
}

function readAccessToken(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const data = (body as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const token = (data as { accessToken?: unknown }).accessToken;
  return typeof token === "string" && token !== "" ? token : null;
}

export function createSession(options: SessionOptions = {}): Session {
  const lockName = options.lockName ?? "docket-refresh";
  const channel =
    typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel(options.channelName ?? "docket-session");

  let token: string | null = null;
  let expiresAtMs = 0;
  let inFlight: Promise<string | null> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: SessionState = { status: "unknown", bootError: null };
  const listeners = new Set<() => void>();
  const refreshedListeners = new Set<(data: unknown) => void>();

  function setState(next: SessionState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function isFresh() {
    return token !== null && expiresAtMs - Date.now() > REFRESH_EARLY_MS;
  }

  async function withLock<T>(callback: () => Promise<T>): Promise<T> {
    // Every browser the app supports has Web Locks; without them, single-flight still
    // holds inside the tab.
    if (!("locks" in navigator)) return callback();
    let result: T | undefined;
    await navigator.locks.request(lockName, async () => {
      result = await callback();
    });
    return result as T;
  }

  function schedule() {
    clearTimeout(timer);
    timer = undefined;
    if (expiresAtMs === 0) return; // unreadable expiry: the 401 path refreshes instead
    const delay = Math.max(expiresAtMs - Date.now() - REFRESH_EARLY_MS, MIN_REFRESH_DELAY_MS);
    timer = setTimeout(() => {
      // A failure here (offline, 429, 503) keeps the session; the next request's 401 retries.
      refresh(token).catch(() => undefined);
    }, delay);
  }

  function adopt(next: string) {
    token = next;
    expiresAtMs = readTokenExpiry(next);
    schedule();
    if (state.status !== "signed-in") setState({ status: "signed-in" });
  }

  function clearLocal(reason: SignedOutReason) {
    token = null;
    expiresAtMs = 0;
    clearTimeout(timer);
    timer = undefined;
    setState({ status: "signed-out", reason });
  }

  function signOutEverywhere(reason: "logout" | "ended") {
    if (state.status === "signed-out") return;
    // Listeners run inside clearLocal: the app clears the Query cache and navigates.
    clearLocal(reason);
    channel?.postMessage({ type: "signed-out", reason } satisfies ChannelMessage);
  }

  function setToken(next: string) {
    adopt(next);
    channel?.postMessage({ type: "token", token: next } satisfies ChannelMessage);
  }

  async function refreshOverNetwork(): Promise<string | null> {
    let response: Response;
    try {
      // Plain fetch, not the API client: its auth middleware must never recurse into refresh.
      response = await fetch(apiUrl("/api/v1/auth/refresh"), {
        method: "POST",
        credentials: "include",
      });
    } catch (error) {
      throw networkProblem(error);
    }

    if (response.ok) {
      const body: unknown = await response.json().catch(() => null);
      const next = readAccessToken(body);
      if (!next) throw problemFromBody(response, null);
      setToken(next);
      const data = (body as { data: unknown }).data;
      for (const listener of refreshedListeners) listener(data);
      return next;
    }

    if (response.status === 401) {
      // Every 401 from refresh ends the session (INVALID_REFRESH_TOKEN, TOKEN_REUSE_DETECTED,
      // REFRESH_TOKEN_REQUIRED, TOKEN_EXPIRED, USER_NOT_FOUND). Never "refresh again".
      if (state.status === "unknown") clearLocal("boot");
      else signOutEverywhere("ended");
      return null;
    }

    throw await readProblem(response); // 429, 503: the caller shows a retry state
  }

  function refresh(failedToken: string | null = token): Promise<string | null> {
    inFlight ??= withLock(async () => {
      // Another tab may have refreshed (and shared its token) while this one waited.
      if (token !== null && token !== failedToken && isFresh()) return token;
      return refreshOverNetwork();
    }).finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  let booting: Promise<void> | null = null;

  function boot(): Promise<void> {
    // Route guards call this on every navigation: only the first call (or a retry after
    // bootError) does anything, and concurrent callers share it.
    if (state.status !== "unknown") return Promise.resolve();
    const retrying = state.bootError !== null;
    booting ??= (async () => {
      if (retrying) setState({ status: "unknown", bootError: null });
      try {
        await refresh(null);
      } catch (error) {
        setState({
          status: "unknown",
          bootError: isApiProblem(error) ? error : networkProblem(error),
        });
      }
    })().finally(() => {
      booting = null;
    });
    return booting;
  }

  async function logout() {
    // Inside the lock, so no refresh (here or in another tab) rotates the cookie mid-logout
    // and leaves a live session behind.
    await withLock(async () => {
      const current = token;
      try {
        await fetch(apiUrl("/api/v1/auth/logout"), {
          method: "POST",
          credentials: "include",
          headers: current ? { Authorization: `Bearer ${current}` } : {},
        });
      } catch {
        // Sign out locally even if the server can't be reached.
      }
    });
    signOutEverywhere("logout");
  }

  function onMessage(event: MessageEvent) {
    const message = parseMessage(event.data);
    if (!message) return;
    if (message.type === "token") adopt(message.token);
    else if (state.status !== "signed-out") clearLocal(message.reason); // no re-broadcast
  }

  function onVisible() {
    // Timers are throttled in background tabs: catch up when the user comes back.
    if (document.visibilityState === "visible" && token !== null && !isFresh()) {
      refresh(token).catch(() => undefined);
    }
  }

  channel?.addEventListener("message", onMessage);
  document.addEventListener("visibilitychange", onVisible);

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getAccessToken: () => token,
    onRefreshed(listener) {
      refreshedListeners.add(listener);
      return () => {
        refreshedListeners.delete(listener);
      };
    },
    setToken,
    refresh,
    boot,
    logout,
    endSession: () => {
      signOutEverywhere("ended");
    },
    dispose() {
      clearTimeout(timer);
      channel?.removeEventListener("message", onMessage);
      channel?.close();
      document.removeEventListener("visibilitychange", onVisible);
      listeners.clear();
    },
  };
}

/** The app's session. Tests create their own with createSession(). */
export const session = createSession();
