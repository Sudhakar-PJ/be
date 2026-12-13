import { createFileRoute } from "@tanstack/react-router";
import { ListTodoIcon, PlusIcon } from "lucide-react";
import { useCallback, useMemo } from "react";

import { ErrorState } from "@/components/states/error-state";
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
import { useProject, useWorkspaceMembers } from "@/features/projects/api";
import { useCustomFields, useTasks } from "@/features/tasks/api";
import { CreateTaskDialog } from "@/features/tasks/create-task-dialog";
import {
  activeFilters,
  filterableFields,
  hasFilters,
  parseTaskSearch,
  type TaskSearch,
} from "@/features/tasks/search";
import { TaskFilters } from "@/features/tasks/task-filters";
import { TaskSheet } from "@/features/tasks/task-sheet";
import { TaskTable } from "@/features/tasks/task-table";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import type { Project } from "@/lib/api/responses";

export const Route = createFileRoute("/_app/w/$workspaceId/projects/$projectId/")({
  staticData: { title: "Project" },
  validateSearch: parseTaskSearch,
  component: TasksPage,
});

function TasksPage() {
  const { workspaceId, projectId } = Route.useParams();
  // The layout has loaded it (and handled not-found and errors) before this renders.
  const project = useProject(workspaceId, projectId).data;
  if (!project) return null;
  return <Tasks workspaceId={workspaceId} project={project} />;
}

function Tasks({ workspaceId, project }: { workspaceId: string; project: Project }) {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const workspace = useCurrentWorkspace();
  const members = useWorkspaceMembers(workspaceId);
  const customFields = useCustomFields(workspaceId, project.id);
  const filterFields = useMemo(() => filterableFields(customFields.data), [customFields.data]);
  const multiSelectKeys = useMemo(
    () =>
      new Set(filterFields.filter((f) => f.fieldType === "MULTI_SELECT").map((f) => f.fieldKey)),
    [filterFields],
  );
  // A custom field filter waits for the field definitions: a multi-select filter is sent
  // differently from a dropdown one.
  const ready = !search.cf || customFields.isSuccess || customFields.isError;
  const tasks = useTasks(workspaceId, project.id, search, multiSelectKeys, { wait: !ready });
  const archived = project.status === "ARCHIVED";
  const canCreate = !!workspace?.can.edit && !archived;

  const setSearch = useCallback(
    (next: TaskSearch) => {
      // Filters replace the history entry: Back leaves the list, not the last keystroke.
      // Only the filters in use, so the URL stays short and holds nothing unchecked.
      void navigate({ search: activeFilters(next), replace: true });
    },
    [navigate],
  );
  const closeTask = useCallback(() => {
    void navigate({ search: (prev) => activeFilters({ ...prev, task: undefined }) });
  }, [navigate]);

  const newTask = canCreate ? (
    <CreateTaskDialog workspaceId={workspaceId} project={project}>
      <Button>
        <PlusIcon data-icon="inline-start" />
        New task
      </Button>
    </CreateTaskDialog>
  ) : null;

  const rows = tasks.data?.pages.flatMap((page) => page.items);
  const filtered = hasFilters(search);

  return (
    <div className="flex flex-col gap-3">
      {/* Phones: New task above the search, so the search keeps the full width. */}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <TaskFilters
            search={search}
            onChange={setSearch}
            members={members.data}
            customFields={filterFields}
          />
        </div>
        {newTask && <div className="self-end sm:self-auto">{newTask}</div>}
      </div>
      {archived && (
        <p className="text-sm text-muted-foreground">
          This project is archived. Unarchive it on the About tab to add tasks.
        </p>
      )}

      {tasks.isError ? (
        <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} />
      ) : !ready || !rows ? (
        <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading tasks">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        filtered ? (
          <Empty className="border border-dashed">
            <EmptyHeader>
              <EmptyTitle>No tasks match these filters</EmptyTitle>
              <EmptyDescription>Try fewer filters, or a different search.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                variant="outline"
                onClick={() => {
                  setSearch({ task: search.task });
                }}
              >
                Clear filters
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <Empty className="border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ListTodoIcon />
              </EmptyMedia>
              <EmptyTitle>No tasks yet</EmptyTitle>
              <EmptyDescription>
                {canCreate
                  ? `Tasks in ${project.name} get IDs like ${project.key}-1.`
                  : "Nothing has been added to this project yet."}
              </EmptyDescription>
            </EmptyHeader>
            {newTask && <EmptyContent>{newTask}</EmptyContent>}
          </Empty>
        )
      ) : (
        <TaskTable
          tasks={rows}
          projectKey={project.key}
          members={members.data}
          hasNextPage={tasks.hasNextPage}
          isFetchingNextPage={tasks.isFetchingNextPage}
          fetchNextPage={tasks.fetchNextPage}
          openTaskId={search.task}
        />
      )}
      <TaskSheet
        workspaceId={workspaceId}
        project={project}
        taskId={search.task}
        onClose={closeTask}
      />
    </div>
  );
}
