import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useProject } from "@/features/projects/api";
import { TaskDetail } from "@/features/tasks/task-detail";

export const Route = createFileRoute("/_app/w/$workspaceId/projects/$projectId/tasks/$taskId")({
  staticData: { title: "Task" },
  component: TaskPage,
});

/** Another task's page, from a subtask, parent or link on this one. */
function PageTaskLink({
  taskId,
  className,
  children,
}: {
  taskId: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      from="/w/$workspaceId/projects/$projectId/tasks/$taskId"
      to="/w/$workspaceId/projects/$projectId/tasks/$taskId"
      params={(prev) => ({ ...prev, taskId })}
      className={className}
    >
      {children}
    </Link>
  );
}

/** A task on its own page: where email links and "Open as page" land. */
function TaskPage() {
  const { workspaceId, projectId, taskId } = Route.useParams();
  const navigate = useNavigate();
  // The project layout has loaded it (and handled not-found and errors) before this renders.
  const project = useProject(workspaceId, projectId).data;
  if (!project) return null;
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Link
        to="/w/$workspaceId/projects/$projectId"
        params={{ workspaceId, projectId }}
        className="inline-flex items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon className="size-4" />
        All tasks
      </Link>
      <TaskDetail
        workspaceId={workspaceId}
        project={project}
        taskId={taskId}
        TaskLink={PageTaskLink}
        onDeleted={() => {
          void navigate({
            to: "/w/$workspaceId/projects/$projectId",
            params: { workspaceId, projectId },
          });
        }}
      />
    </div>
  );
}
