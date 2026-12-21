import { createFileRoute, Link, Outlet, useSearch } from "@tanstack/react-router";
import { LockIcon } from "lucide-react";

import { ErrorState } from "@/components/states/error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useProject } from "@/features/projects/api";
import { activeFilters, parseTaskSearch } from "@/features/tasks/search";
import { isApiProblem } from "@/lib/api/problem";
import type { Project } from "@/lib/api/responses";

export const Route = createFileRoute("/_app/w/$workspaceId/projects/$projectId")({
  staticData: { title: "Project" },
  component: ProjectLayout,
});

/** The project's name and its views: List (the default), Board and About. */
function ProjectLayout() {
  const { workspaceId, projectId } = Route.useParams();
  const project = useProject(workspaceId, projectId);

  if (isApiProblem(project.error) && project.error.code === "PROJECT_NOT_FOUND") {
    return <NotAvailable workspaceId={workspaceId} />;
  }
  if (project.isError) {
    return <ErrorState error={project.error} onRetry={() => void project.refetch()} />;
  }
  if (project.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Skeleton className="h-6 w-64 max-w-full" />
        <Skeleton className="h-8 w-40" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <ProjectHeader workspaceId={workspaceId} project={project.data} />
      <Outlet />
    </div>
  );
}

const tab =
  "-mb-px inline-flex h-9 items-center border-b-2 border-transparent px-1 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none data-[status=active]:border-primary data-[status=active]:font-medium data-[status=active]:text-foreground";

function ProjectHeader({ workspaceId, project }: { workspaceId: string; project: Project }) {
  const params = { workspaceId, projectId: project.id };
  // List and Board share their filters: switching view keeps them (not the open task).
  const filters = {
    ...activeFilters(parseTaskSearch(useSearch({ strict: false }))),
    task: undefined,
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs">{project.key}</span>
        <h2 id="project-name" className="min-w-0 text-lg font-semibold break-words">
          {project.name}
        </h2>
        {project.status === "ARCHIVED" && <Badge variant="outline">Archived</Badge>}
        {project.visibility === "PRIVATE" && (
          <Badge variant="secondary">
            <LockIcon />
            Private
          </Badge>
        )}
      </div>
      <nav aria-label="Project views" className="flex gap-4 border-b">
        <Link
          to="/w/$workspaceId/projects/$projectId"
          params={params}
          search={filters}
          activeOptions={{ exact: true, includeSearch: false }}
          className={tab}
        >
          List
        </Link>
        <Link
          to="/w/$workspaceId/projects/$projectId/board"
          params={params}
          search={{ ...filters, status: undefined }}
          activeOptions={{ includeSearch: false }}
          className={tab}
        >
          Board
        </Link>
        <Link to="/w/$workspaceId/projects/$projectId/about" params={params} className={tab}>
          About
        </Link>
      </nav>
    </div>
  );
}

function NotAvailable({ workspaceId }: { workspaceId: string }) {
  return (
    <Empty className="max-w-3xl border border-dashed">
      <EmptyHeader>
        <EmptyTitle>This project isn't available</EmptyTitle>
        <EmptyDescription>
          It may have been deleted, or it's private and you're not one of its members.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link to="/w/$workspaceId/projects" params={{ workspaceId }}>
            All projects
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
