import { createFileRoute, Link, Outlet, useLocation } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";

export const Route = createFileRoute("/_app/w/$workspaceId/settings")({
  staticData: { title: "Settings" },
  component: SettingsLayout,
});

// The project tabs' look (List, Board, About).
const tab =
  "-mb-px inline-flex h-9 shrink-0 items-center border-b-2 border-transparent px-1 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none data-[status=active]:border-primary data-[status=active]:font-medium data-[status=active]:text-foreground";

/**
 * Workspace settings: owners and admins. The role is read live, so someone who lowers their
 * own role here sees this page close behind them.
 */
function SettingsLayout() {
  const { workspaceId } = Route.useParams();
  const workspace = useCurrentWorkspace();
  if (!workspace) return <Skeleton className="h-8 w-64" />;
  if (!workspace.can.admin) {
    return (
      <Empty className="max-w-3xl border border-dashed">
        <EmptyHeader>
          <EmptyTitle>Only owners and admins can open settings</EmptyTitle>
          <EmptyDescription>
            Ask an owner of {workspace.name} if you need a role that can manage members.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild variant="outline">
            <Link to="/w/$workspaceId" params={{ workspaceId }}>
              Back to the overview
            </Link>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <SettingsNav workspaceId={workspaceId} />
      <Outlet />
    </div>
  );
}

function SettingsNav({ workspaceId }: { workspaceId: string }) {
  const nav = useRef<HTMLElement>(null);
  const pathname = useLocation({ select: (location) => location.pathname });
  // On a narrow screen the tabs scroll sideways: keep the open one in view.
  useEffect(() => {
    const active = nav.current?.querySelector<HTMLElement>('[data-status="active"]');
    if (nav.current && active) {
      nav.current.scrollLeft =
        active.offsetLeft - (nav.current.clientWidth - active.offsetWidth) / 2;
    }
  }, [pathname]);
  return (
    <nav
      ref={nav}
      aria-label="Settings sections"
      className="relative flex max-w-4xl gap-4 overflow-x-auto border-b pe-2"
    >
      <Link to="/w/$workspaceId/settings/members" params={{ workspaceId }} className={tab}>
        Members
      </Link>
      <Link to="/w/$workspaceId/settings/general" params={{ workspaceId }} className={tab}>
        General
      </Link>
      <Link to="/w/$workspaceId/settings/fields" params={{ workspaceId }} className={tab}>
        Custom fields
      </Link>
      <Link to="/w/$workspaceId/settings/tokens" params={{ workspaceId }} className={tab}>
        Access tokens
      </Link>
      <Link to="/w/$workspaceId/settings/webhooks" params={{ workspaceId }} className={tab}>
        Webhooks
      </Link>
    </nav>
  );
}
