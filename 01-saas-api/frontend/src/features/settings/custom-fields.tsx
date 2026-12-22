import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { FormRootError } from "@/components/forms/form-root-error";
import { ErrorState } from "@/components/states/error-state";
import { problemSentence, showToast } from "@/components/states/notify-problem";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useProject } from "@/features/projects/api";
import type { CustomField } from "@/lib/api/responses";

import { useAllCustomFields, useDeleteCustomField } from "./api";
import { CreateFieldDialog } from "./create-field-dialog";
import { EditFieldDialog } from "./edit-field-dialog";
import { FIELD_TYPE_LABEL } from "./labels";

export function CustomFields({ workspaceId }: { workspaceId: string }) {
  const fields = useAllCustomFields(workspaceId);
  const [deleting, setDeleting] = useState<CustomField | null>(null);
  const [editing, setEditing] = useState<CustomField | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // Workspace-wide first, then each project's own, in the order they were made.
  const groups = new Map<string | null, CustomField[]>([[null, []]]);
  for (const field of fields.data ?? []) {
    groups.set(field.projectId, [...(groups.get(field.projectId) ?? []), field]);
  }

  return (
    <section aria-labelledby="fields-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2
            id="fields-heading"
            ref={heading}
            tabIndex={-1}
            className="rounded-sm text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
          >
            Custom fields
          </h2>
          <p className="text-sm text-muted-foreground">
            Extra fields on task forms. Dropdown and multi-select fields also become filters.
          </p>
        </div>
        <CreateFieldDialog workspaceId={workspaceId} existing={fields.data}>
          <Button disabled={!fields.data}>
            <PlusIcon data-icon="inline-start" />
            New field
          </Button>
        </CreateFieldDialog>
      </div>

      {fields.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : fields.isError ? (
        <ErrorState error={fields.error} onRetry={() => void fields.refetch()} />
      ) : fields.data.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>No custom fields yet</EmptyTitle>
            <EmptyDescription>
              Add one for what your tasks need to track, like an environment or story points.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="mt-2 flex flex-col gap-5">
          {[...groups].map(
            ([projectId, list]) =>
              list.length > 0 && (
                <FieldGroup
                  key={projectId ?? "all"}
                  workspaceId={workspaceId}
                  projectId={projectId}
                  fields={list}
                  onEdit={setEditing}
                  onDelete={setDeleting}
                />
              ),
          )}
        </div>
      )}

      <EditFieldDialog
        workspaceId={workspaceId}
        field={editing}
        onClose={() => {
          setEditing(null);
        }}
      />
      <DeleteFieldDialog
        workspaceId={workspaceId}
        field={deleting}
        onClose={() => {
          setDeleting(null);
        }}
        // The row's delete button, where focus would go back, is gone.
        focusAfterDelete={() => heading.current?.focus()}
      />
    </section>
  );
}

function FieldGroup({
  workspaceId,
  projectId,
  fields,
  onEdit,
  onDelete,
}: {
  workspaceId: string;
  projectId: string | null;
  fields: CustomField[];
  onEdit: (field: CustomField) => void;
  onDelete: (field: CustomField) => void;
}) {
  const headingId = `fields-${projectId ?? "all"}`;
  return (
    <div className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium text-muted-foreground">
        {projectId ? (
          <ProjectName workspaceId={workspaceId} projectId={projectId} />
        ) : (
          "All projects"
        )}
      </h3>
      <ul aria-labelledby={headingId} className="divide-y rounded-lg border">
        {fields.map((field) => (
          <li key={field.id} className="flex items-start gap-1 p-3">
            <div className="me-2 flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 text-sm font-medium break-words">{field.name}</span>
                <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs wrap-anywhere">
                  {field.fieldKey}
                </span>
                {field.isRequired && <Badge variant="outline">Required</Badge>}
              </div>
              <p className="text-sm break-words text-muted-foreground">
                {FIELD_TYPE_LABEL[field.fieldType]}
                {field.options?.length ? `: ${optionsPreview(field.options)}` : null}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Edit field ${field.name}`}
              onClick={() => {
                onEdit(field);
              }}
            >
              <PencilIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Delete field ${field.name}`}
              onClick={() => {
                onDelete(field);
              }}
            >
              <Trash2Icon />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function optionsPreview(options: string[]): string {
  const shown = options.slice(0, 5).join(", ");
  return options.length > 5 ? `${shown} and ${options.length - 5} more` : shown;
}

/** From the project's own query: a field can belong to a project past the first page. */
function ProjectName({ workspaceId, projectId }: { workspaceId: string; projectId: string }) {
  const project = useProject(workspaceId, projectId);
  if (project.data) return <>Only in {project.data.name}</>;
  return <>{project.isError ? "Only in a project in the trash" : "Only in one project"}</>;
}

function DeleteFieldDialog({
  workspaceId,
  field,
  onClose,
  focusAfterDelete,
}: {
  workspaceId: string;
  field: CustomField | null;
  onClose: () => void;
  focusAfterDelete: () => void;
}) {
  const deleted = useRef(false);
  const remove = useDeleteCustomField(workspaceId, {
    onSuccess: (_, { name }) => {
      deleted.current = true;
      onClose();
      showToast((toast) => toast.success(`Field “${name}” deleted`));
    },
    onError: (error) => {
      if (error.code !== "CUSTOM_FIELD_NOT_FOUND") return;
      deleted.current = true;
      onClose();
      showToast((toast) => toast.info("That field was already deleted"));
    },
  });
  const error = remove.error?.code === "CUSTOM_FIELD_NOT_FOUND" ? null : remove.error;

  return (
    <AlertDialog
      open={!!field}
      onOpenChange={(open) => {
        if (open || remove.isPending) return;
        remove.reset();
        onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          if (!deleted.current) return;
          deleted.current = false;
          event.preventDefault();
          focusAfterDelete();
        }}
      >
        {field && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle className="break-words">Delete “{field.name}”?</AlertDialogTitle>
              <AlertDialogDescription>
                It goes from every task form and filter. Values already set stay stored with the
                tasks: a new field with the key{" "}
                <span className="font-mono wrap-anywhere">{field.fieldKey}</span> in the same place
                shows them again.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <FormRootError
              error={error ? { type: "problem", message: problemSentence(error) } : undefined}
              problem={error ?? undefined}
            />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => {
                  remove.mutate(field);
                }}
              >
                {remove.isPending && <Spinner data-icon="inline-start" />}
                Delete field
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
