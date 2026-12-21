import { zodResolver } from "@hookform/resolvers/zod";
import { useState, type ReactNode } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { Project } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useUpdateProject, useWorkspaceMembers, type ProjectChanges } from "./api";
import { LeadField, PrivateField } from "./fields";

const schema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Use at least 2 characters")
    .max(150, "Use 150 characters or fewer"),
  description: z.string().trim().max(1000, "Use 1,000 characters or fewer"),
  private: z.boolean(),
  leadId: z.string().nullable(),
});
type Values = z.infer<typeof schema>;

const LOCKED = "Only workspace admins or the project lead can change this.";

const MESSAGES: CodeMessages<Values> = {
  PROJECT_LEAD_REQUIRED: { root: LOCKED.replace("this", "visibility or the lead") },
  INVALID_PROJECT_LEAD: { field: "leadId", message: "Choose someone in this workspace." },
};

export function EditProjectDialog({
  workspaceId,
  project,
  canManage,
  children,
}: {
  workspaceId: string;
  project: Project;
  /** Visibility and lead: admins or the project lead. */
  canManage: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
        // A stray click outside would lose what was typed: Esc, Cancel and × still close it.
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>Edit project</DialogTitle>
          <DialogDescription>
            The key <span className="font-mono">{project.key}</span> stays the same, so task IDs and
            links keep working.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <EditProjectForm
            workspaceId={workspaceId}
            project={project}
            canManage={canManage}
            onDone={() => {
              setOpen(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditProjectForm({
  workspaceId,
  project,
  canManage,
  onDone,
}: {
  workspaceId: string;
  project: Project;
  canManage: boolean;
  onDone: () => void;
}) {
  const members = useWorkspaceMembers(workspaceId);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: project.name,
      description: project.description ?? "",
      private: project.visibility === "PRIVATE",
      leadId: project.leadId,
    },
  });
  const update = useUpdateProject(workspaceId, project.id, {
    onSuccess: onDone,
    onError: (error) => {
      applyServerErrors(form, error, MESSAGES);
    },
  });

  return (
    <form
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit((values) => {
          // Only what changed: a member's edit never touches the fields they can't change.
          const changes: ProjectChanges = {};
          if (values.name !== project.name) changes.name = values.name;
          if (values.description !== (project.description ?? "")) {
            changes.description = values.description;
          }
          const visibility = values.private ? "PRIVATE" : "WORKSPACE";
          if (visibility !== project.visibility) changes.visibility = visibility;
          if (values.leadId !== project.leadId) changes.leadId = values.leadId;
          if (Object.keys(changes).length === 0) {
            onDone();
            return;
          }
          update.mutate(changes);
        })(event);
      }}
      className="flex flex-col gap-6"
    >
      <FieldGroup>
        <Controller
          name="name"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="edit-project-name">Name</FieldLabel>
              <Input
                {...field}
                id="edit-project-name"
                autoComplete="off"
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="description"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="edit-project-description">Description</FieldLabel>
              <Textarea
                {...field}
                id="edit-project-description"
                rows={4}
                maxLength={1000}
                className="max-h-48"
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="leadId"
          control={form.control}
          render={({ field, fieldState }) => (
            <div>
              <LeadField
                id="edit-project-lead"
                members={members.data}
                value={field.value}
                onChange={field.onChange}
                disabled={!canManage}
                {...(canManage ? {} : { hint: LOCKED })}
              />
              <FieldError errors={[fieldState.error]} />
            </div>
          )}
        />
        <Controller
          name="private"
          control={form.control}
          render={({ field }) => (
            <PrivateField
              id="edit-project-private"
              checked={field.value}
              onChange={field.onChange}
              disabled={!canManage}
              {...(canManage ? {} : { hint: LOCKED })}
            />
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={update.error} />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={update.isPending}>
          {update.isPending && <Spinner data-icon="inline-start" />}
          Save changes
        </Button>
      </DialogFooter>
    </form>
  );
}
