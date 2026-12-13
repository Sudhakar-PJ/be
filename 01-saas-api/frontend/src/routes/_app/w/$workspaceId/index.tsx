import { createFileRoute, Link } from "@tanstack/react-router";
import { FolderKanbanIcon, PlusIcon } from "lucide-react";

import { ErrorState } from "@/components/states/error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { CreateProjectDialog } from "@/features/projects/create-project-dialog";
import { useWorkspaceSummary } from "@/features/workspaces/api";
import { ROLE_LABEL } from "@/features/workspaces/permissions";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";

export const Route = createFileRoute("/_app/w/$workspaceId/")({
  staticData: { title: "Overview" },
  component: Overview,
});

function Overview() {
  const { workspaceId } = Route.useParams();
  const workspace = useCurrentWorkspace();
  const summary = useWorkspaceSummary(workspaceId);

  if (summary.isError) {
    return <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />;
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <section aria-labelledby="workspace-name" className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="workspace-name" className="text-lg font-semibold break-words">
            {workspace?.name}
          </h2>
          {workspace && <Badge variant="secondary">{ROLE_LABEL[workspace.role]}</Badge>}
        </div>
        {workspace && (
          <p className="font-mono text-xs break-all text-muted-foreground">{workspace.slug}</p>
        )}
      </section>

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border sm:max-w-sm">
        <Stat
          label="Projects"
          value={summary.data?.projectCount}
          link={
            <Link
              to="/w/$workspaceId/projects"
              params={{ workspaceId }}
              className="underline-offset-4 hover:underline"
            >
              {summary.data?.projectCount}
            </Link>
          }
        />
        <Stat label="Members" value={summary.data?.memberCount} />
      </dl>

      {summary.data?.projectCount === 0 && (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderKanbanIcon />
            </EmptyMedia>
            <EmptyTitle>No projects yet</EmptyTitle>
            <EmptyDescription>
              {workspace?.can.edit
                ? "Projects hold your tasks. The projects you create will appear here."
                : "Projects hold your team's tasks. You'll see them here once a teammate creates one."}
            </EmptyDescription>
          </EmptyHeader>
          {workspace?.can.edit && (
            <EmptyContent>
              <CreateProjectDialog workspaceId={workspaceId}>
                <Button variant="outline">
                  <PlusIcon data-icon="inline-start" />
                  New project
                </Button>
              </CreateProjectDialog>
            </EmptyContent>
          )}
        </Empty>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  link,
}: {
  label: string;
  value: number | undefined;
  link?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5 bg-background px-3 py-2">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="font-mono text-lg tabular-nums">
        {value === undefined ? <Skeleton className="my-1 h-5 w-8" /> : (link ?? value)}
      </dd>
    </div>
  );
}
