import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { qk } from "@/lib/api/query-keys";
import type { Project } from "@/lib/api/responses";

// The form (and react-hook-form with it) loads when the dialog is first wanted, not with the
// list or board. Pointing at or focusing the trigger starts the download early.
const loadForm = () => import("./create-task-form");
const CreateTaskForm = lazy(() => loadForm().then((m) => ({ default: m.CreateTaskForm })));
const preloadForm = () => void loadForm();

export function CreateTaskDialog({
  workspaceId,
  project,
  children,
}: {
  workspaceId: string;
  project: Project;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  // The project was archived while the form was open (PROJECT_ARCHIVED). The form says so;
  // once it's closed, the project is loaded again, so the page shows it archived and stops
  // offering New task. Not before: that would take the dialog away mid-sentence.
  const archived = useRef(false);
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next && archived.current) {
      archived.current = false;
      void queryClient.invalidateQueries({ queryKey: qk.project(workspaceId, project.id) });
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild onPointerEnter={preloadForm} onFocus={preloadForm}>
        {children}
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
        // A stray click outside would lose what was typed: Esc, Cancel and × still close it.
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>
            In {project.name}. It gets the next {project.key} number.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted per opening: a fresh form and a fresh Idempotency-Key each time. */}
        {open && (
          <Suspense
            fallback={
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner />
                Loading the form…
              </p>
            }
          >
            <CreateTaskForm
              workspaceId={workspaceId}
              project={project}
              onDone={() => {
                setOpen(false);
              }}
              onArchived={() => {
                archived.current = true;
              }}
            />
          </Suspense>
        )}
      </DialogContent>
    </Dialog>
  );
}
