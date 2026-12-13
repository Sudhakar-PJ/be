import { useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { FormRootError } from "@/components/forms/form-root-error";
import { problemSentence, showToast } from "@/components/states/notify-problem";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { Project } from "@/lib/api/responses";

import { useDeleteProject } from "./api";

/** Type the key to confirm: the project and its tasks go to the trash for 30 days. */
export function DeleteProjectDialog({
  workspaceId,
  project,
  children,
}: {
  workspaceId: string;
  project: Project;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const remove = useDeleteProject(workspaceId, project.id, {
    onSuccess: async () => {
      setOpen(false);
      showToast((toast) =>
        toast.success(`${project.name} moved to the trash`, {
          description: "Admins can restore it, with its tasks, for 30 days.",
        }),
      );
      await navigate({ to: "/w/$workspaceId/projects", params: { workspaceId }, replace: true });
    },
    onError: () => {
      // Shown in the dialog.
    },
  });
  const matches = typed.trim().toUpperCase() === project.key;
  const failed = remove.error;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (remove.isPending) return;
        setOpen(next);
        setTyped("");
        remove.reset();
      }}
    >
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Delete {project.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            The project and its tasks move to the trash, where admins can restore them for 30 days.
            Type the project key <span className="font-mono">{project.key}</span> to confirm.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form
          id="delete-project"
          onSubmit={(event) => {
            event.preventDefault();
            if (matches && !remove.isPending) remove.mutate();
          }}
        >
          <Input
            aria-label="Project key"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="characters"
            className="font-mono uppercase"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
          />
        </form>
        <FormRootError
          error={failed ? { type: "problem", message: problemSentence(failed) } : undefined}
          problem={failed}
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <Button
            type="submit"
            form="delete-project"
            variant="destructive"
            disabled={!matches || remove.isPending}
          >
            {remove.isPending && <Spinner data-icon="inline-start" />}
            Delete project
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
