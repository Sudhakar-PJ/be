import type { ReactNode } from "react";

import type { Permissions } from "./permissions";
import { useCurrentWorkspace } from "./use-current-workspace";

/** Renders its children only when the user's role in this workspace allows `action`. */
export function Can({ action, children }: { action: keyof Permissions; children: ReactNode }) {
  const workspace = useCurrentWorkspace();
  return workspace?.can[action] ? children : null;
}
