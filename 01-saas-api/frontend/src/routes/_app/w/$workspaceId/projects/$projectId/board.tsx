import { createFileRoute } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useCallback } from "react";

import { Button } from "@/components/ui/button";
import { useProject, useWorkspaceMembers } from "@/features/projects/api";
import { useFilterFields } from "@/features/tasks/api";
import { CreateTaskDialog } from "@/features/tasks/create-task-dialog";
import {
  activeFilters,
  hasFilters,
  parseTaskSearch,
  type TaskSearch,
} from "@/features/tasks/search";
import { TaskBoard } from "@/features/tasks/task-board";
import { TaskFilters } from "@/features/tasks/task-filters";
import { TaskSheet } from "@/features/tasks/task-sheet";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import type { Project } from "@/lib/api/responses";

export const Route = createFileRoute("/_app/w/$workspaceId/projects/$projectId/board")({
  staticData: { title: "Board" },
  // The list's filters, less status: the columns are the statuses.
  validateSearch: (raw): TaskSearch => ({ ...parseTaskSearch(raw), status: undefined }),
  component: BoardPage,
});

function BoardPage() {
  const { workspaceId, projectId } = Route.useParams();
  // The layout has loaded it (and handled not-found and errors) before this renders.
  const project = useProject(workspaceId, projectId).data;
  if (!project) return null;
  return <Board workspaceId={workspaceId} project={project} />;
}

function Board({ workspaceId, project }: { workspaceId: string; project: Project }) {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const workspace = useCurrentWorkspace();
  const members = useWorkspaceMembers(workspaceId);
  const { fields, multiSelectKeys, ready } = useFilterFields(workspaceId, project.id, search);
  const archived = project.status === "ARCHIVED";
  const canEdit = !!workspace?.can.edit && !archived;

  const setSearch = useCallback(
    (next: TaskSearch) => {
      void navigate({ search: activeFilters(next), replace: true });
    },
    [navigate],
  );
  const closeTask = useCallback(() => {
    void navigate({ search: (prev) => activeFilters({ ...prev, task: undefined }) });
  }, [navigate]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <TaskFilters
            search={search}
            onChange={setSearch}
            members={members.data}
            customFields={fields}
            status={false}
          />
        </div>
        {canEdit && (
          <div className="self-end sm:self-auto">
            <CreateTaskDialog workspaceId={workspaceId} project={project}>
              <Button>
                <PlusIcon data-icon="inline-start" />
                New task
              </Button>
            </CreateTaskDialog>
          </div>
        )}
      </div>
      {archived && (
        <p className="text-sm text-muted-foreground">
          This project is archived. Unarchive it on the About tab to add or move tasks.
        </p>
      )}
      <TaskBoard
        workspaceId={workspaceId}
        projectId={project.id}
        projectKey={project.key}
        search={search}
        multiSelectKeys={multiSelectKeys}
        ready={ready}
        members={members.data}
        canMove={canEdit}
        filtered={hasFilters(search)}
      />
      <TaskSheet
        workspaceId={workspaceId}
        project={project}
        taskId={search.task}
        onClose={closeTask}
      />
    </div>
  );
}
