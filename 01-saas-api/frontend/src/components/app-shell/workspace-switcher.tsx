import { Link } from "@tanstack/react-router";
import { CheckIcon, ChevronsUpDownIcon, LogOutIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { LeaveWorkspaceDialog } from "@/features/members/leave-workspace-dialog";
import { useWorkspaces } from "@/features/workspaces/api";
import { ROLE_LABEL } from "@/features/workspaces/permissions";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";

/** First letter of the workspace's name: its mark until workspaces have avatars. */
function mark(name: string): string {
  return (Array.from(name.trim())[0] ?? "D").toUpperCase();
}

function Mark({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary font-mono text-sm font-medium text-primary-foreground"
    >
      {mark(name)}
    </span>
  );
}

/** The current workspace, and the way to every other one. */
export function WorkspaceSwitcher() {
  const current = useCurrentWorkspace();
  const { data: workspaces = [] } = useWorkspaces();
  const name = current?.name ?? "Docket";
  const [leaving, setLeaving] = useState(false);

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
              <Mark name={name} />
              {/* The name starts with a hidden prefix and then the visible text, so voice
                  control ("click Harbor Labs") and screen readers agree (WCAG 2.5.3). */}
              <span className="sr-only">Workspace:</span>{" "}
              <span className="flex min-w-0 flex-1 flex-col text-left leading-tight">
                <span className="truncate text-sm font-semibold">{name}</span>{" "}
                <span className="truncate text-xs text-muted-foreground">
                  {current ? ROLE_LABEL[current.role] : "No workspace selected"}
                </span>
              </span>
              <ChevronsUpDownIcon className="ml-auto size-4 text-muted-foreground" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            {workspaces.length > 0 && (
              <>
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                  Workspaces
                </DropdownMenuLabel>
                {workspaces.map((workspace) => {
                  const selected = workspace.id === current?.id;
                  return (
                    <DropdownMenuItem key={workspace.id} asChild>
                      <Link
                        to="/w/$workspaceId"
                        params={{ workspaceId: workspace.id }}
                        aria-current={selected ? "page" : undefined}
                      >
                        <Mark name={workspace.name} />
                        <span className="flex min-w-0 flex-1 flex-col leading-tight">
                          <span className="truncate">{workspace.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {ROLE_LABEL[workspace.role]}
                          </span>
                        </span>
                        {selected && <CheckIcon className="size-4" aria-label="Current" />}
                      </Link>
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem asChild>
              <Link to="/workspaces/new">
                <PlusIcon />
                Create workspace
              </Link>
            </DropdownMenuItem>
            {/* Owners leave from the members page, which knows whether they're the last one. */}
            {current && current.role !== "OWNER" && (
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setLeaving(true);
                }}
              >
                <LogOutIcon />
                Leave {current.name}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {current && (
          <LeaveWorkspaceDialog
            workspaceId={current.id}
            workspaceName={current.name}
            open={leaving}
            onOpenChange={setLeaving}
          />
        )}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
