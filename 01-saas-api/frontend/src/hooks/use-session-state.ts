import { useRouteContext } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import type { SessionState } from "@/lib/api/session";

/** The session's status, never its token. */
export function useSessionState(): SessionState {
  const { session } = useRouteContext({ from: "__root__" });
  return useSyncExternalStore(session.subscribe, session.getState);
}
