import { createFileRoute, Link } from "@tanstack/react-router";
import { FolderKanbanIcon, LockIcon, PlusIcon } from "lucide-react";
import { useCallback } from "react";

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
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useProjects, useWorkspaceMembers } from "@/features/projects/api";
import { CreateProjectDialog } from "@/features/projects/create-project-dialog";
import { ProjectFilters } from "@/features/projects/project-filters";
import {
  hasProjectFilters,
  parseProjectSearch,
  toProjectFilters,
  type ProjectSearch,
} from "@/features/projects/search";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import type { Project, WorkspaceMember } from "@/lib/api/responses";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/w/$workspaceId/projects/")({
  staticData: { title: "Projects" },
  validateSearch: parseProjectSearch,
  component: Projects,
});

const head = "h-8 text-xs font-medium text-muted-foreground";
const created = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function Projects() {
  const { workspaceId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const workspace = useCurrentWorkspace();
  const projects = useProjects(workspaceId, toProjectFilters(search));
  const members = useWorkspaceMembers(workspaceId);
  const canCreate = !!workspace?.can.edit;
  const filtered = hasProjectFilters(search);

  const setSearch = useCallback(
    (next: ProjectSearch) => {
      // Replaces the history entry: Back leaves the page, not the last keystroke.
      void navigate({ search: next, replace: true });
    },
    [navigate],
  );

  const rows = projects.data?.pages.flatMap((page) => page.projects);

  return (
    <div className="flex flex-col gap-4">
      {/* The page title ("Projects") is the header's h1; this row holds the filters and the
          action. Phones: New project above the search, so the search keeps the full width. */}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        <ProjectFilters search={search} onChange={setSearch} />
        {canCreate && (
          <div className="self-end sm:self-auto">
            <CreateProjectDialog workspaceId={workspaceId}>
              <Button>
                <PlusIcon data-icon="inline-start" />
                New project
              </Button>
            </CreateProjectDialog>
          </div>
        )}
      </div>

      {projects.isError ? (
        <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
      ) : rows?.length === 0 && filtered ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>No projects match</EmptyTitle>
            <EmptyDescription>
              {search.q
                ? "Try another name or key, or a different status."
                : search.status === "archived"
                  ? "No project in this workspace is archived."
                  : "Every project in this workspace is archived."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              variant="outline"
              onClick={() => {
                setSearch({});
              }}
            >
              Show all projects
            </Button>
          </EmptyContent>
        </Empty>
      ) : rows?.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderKanbanIcon />
            </EmptyMedia>
            <EmptyTitle>No projects yet</EmptyTitle>
            <EmptyDescription>
              {canCreate
                ? "Projects hold your tasks. Create one to start tracking work."
                : "Projects hold your team's tasks. You'll see them here once a teammate creates one."}
            </EmptyDescription>
          </EmptyHeader>
          {canCreate && (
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
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table className="text-[13px]">
            <TableHeader className="bg-background">
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(head, "pl-3")}>Key</TableHead>
                <TableHead className={head}>Name</TableHead>
                <TableHead className={head}>Lead</TableHead>
                <TableHead className={head}>Status</TableHead>
                <TableHead className={cn(head, "pr-3 text-right")}>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows
                ? rows.map((project) => (
                    <ProjectRow
                      key={project.id}
                      workspaceId={workspaceId}
                      project={project}
                      members={members.data}
                    />
                  ))
                : [0, 1, 2].map((i) => (
                    <TableRow key={i} className="h-9">
                      <TableCell colSpan={5} className="px-3">
                        <Skeleton className="h-4 w-full max-w-md" />
                      </TableCell>
                    </TableRow>
                  ))}
            </TableBody>
          </Table>
        </div>
      )}

      {projects.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          disabled={projects.isFetchingNextPage}
          onClick={() => void projects.fetchNextPage()}
        >
          {projects.isFetchingNextPage && <Spinner data-icon="inline-start" />}
          Show more projects
        </Button>
      )}
    </div>
  );
}

function ProjectRow({
  workspaceId,
  project,
  members,
}: {
  workspaceId: string;
  project: Project;
  members: WorkspaceMember[] | undefined;
}) {
  const archived = project.status === "ARCHIVED";
  const lead = project.leadId ? members?.find((m) => m.userId === project.leadId) : undefined;
  return (
    <TableRow className={cn("h-9 [&>td]:py-1.5", archived && "text-muted-foreground")}>
      <TableCell className="bg-muted pl-3 font-mono text-xs">{project.key}</TableCell>
      <TableCell className="w-full max-w-0 min-w-56">
        <span className="flex min-w-0 items-center gap-1.5">
          <Link
            to="/w/$workspaceId/projects/$projectId"
            params={{ workspaceId, projectId: project.id }}
            className="truncate font-medium underline-offset-4 hover:underline"
            title={project.name}
          >
            {project.name}
          </Link>
          {project.visibility === "PRIVATE" && (
            <LockIcon aria-label="Private" className="size-3.5 shrink-0 text-muted-foreground" />
          )}
        </span>
      </TableCell>
      <TableCell className="max-w-48 whitespace-nowrap">
        {lead ? (
          <span className="block truncate" title={lead.fullName}>
            {lead.fullName}
          </span>
        ) : project.leadId ? (
          members ? (
            <span className="text-muted-foreground">Former member</span>
          ) : (
            <Skeleton className="h-4 w-24" />
          )
        ) : (
          <span className="text-muted-foreground">No lead</span>
        )}
      </TableCell>
      <TableCell>
        {archived ? <Badge variant="outline">Archived</Badge> : <span>Active</span>}
      </TableCell>
      <TableCell className="pr-3 text-right whitespace-nowrap tabular-nums">
        <time dateTime={project.createdAt}>{created.format(new Date(project.createdAt))}</time>
      </TableCell>
    </TableRow>
  );
}
