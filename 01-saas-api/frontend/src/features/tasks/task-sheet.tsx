import { Link } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { lazy, Suspense, type ReactNode, type Ref } from "react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { Project } from "@/lib/api/responses";

import { TaskDetailSkeleton } from "./task-detail-skeleton";
import { TaskName } from "./task-name";

// The editor (and the form code it brings) loads when a task is first opened, not with the
// list or board. Hovering or focusing a task link starts the download early.
const loadTaskDetail = () => import("./task-detail");
const TaskDetail = lazy(() => loadTaskDetail().then((m) => ({ default: m.TaskDetail })));
const preloadTaskDetail = () => void loadTaskDetail();

/**
 * Opens a task in the side sheet over the current view, list or board (the `task` search
 * param). The board passes `ref` and `aria-describedby`: the link is the card's drag handle
 * for the keyboard.
 */
export function SheetTaskLink({
  taskId,
  className,
  children,
  ref,
  "aria-describedby": describedBy,
}: {
  taskId: string;
  className?: string;
  children: ReactNode;
  ref?: Ref<HTMLAnchorElement>;
  "aria-describedby"?: string | undefined;
}) {
  return (
    <Link
      ref={ref}
      to="."
      search={(prev: Record<string, unknown>) => ({ ...prev, task: taskId })}
      className={className}
      aria-describedby={describedBy}
      onPointerEnter={preloadTaskDetail}
      onFocus={preloadTaskDetail}
      // A link's native drag would fight the board's.
      draggable={false}
    >
      {children}
    </Link>
  );
}

/**
 * The side sheet of the task list and board. The open task is in the URL, so Back closes it
 * and the link can be shared; the view and its filters stay underneath.
 */
export function TaskSheet({
  workspaceId,
  project,
  taskId,
  onClose,
}: {
  workspaceId: string;
  project: Project;
  taskId: string | undefined;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={!!taskId}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full gap-0 sm:max-w-2xl">
        <SheetHeader className="border-b">
          {/* Named after its task, so a screen reader says which one opened. */}
          <SheetTitle className="truncate">
            {taskId ? (
              <TaskName workspaceId={workspaceId} taskId={taskId} projectKey={project.key} />
            ) : (
              "Task"
            )}
          </SheetTitle>
          <SheetDescription className="sr-only">
            The task's details. Changes are saved with Save changes.
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 pt-4">
          {taskId && (
            <Suspense fallback={<TaskDetailSkeleton />}>
              <TaskDetail
                workspaceId={workspaceId}
                project={project}
                taskId={taskId}
                TaskLink={SheetTaskLink}
                onDeleted={onClose}
                actions={
                  <Button asChild variant="ghost" size="sm">
                    <Link
                      to="/w/$workspaceId/projects/$projectId/tasks/$taskId"
                      params={{ workspaceId, projectId: project.id, taskId }}
                    >
                      <ExternalLinkIcon data-icon="inline-start" />
                      <span className="sr-only sm:not-sr-only">Open as page</span>
                    </Link>
                  </Button>
                }
              />
            </Suspense>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
