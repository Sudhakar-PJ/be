import { zodResolver } from "@hookform/resolvers/zod";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState, type ReactNode } from "react";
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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useCreateProject, useWorkspaceMembers } from "./api";
import { LeadField, PrivateField } from "./fields";
import { PROJECT_KEY_PATTERN, suggestKey } from "./project-key";

// Limits match the backend's createProjectSchema.
const schema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Use at least 2 characters")
    .max(150, "Use 150 characters or fewer"),
  key: z
    .string()
    .trim()
    .regex(PROJECT_KEY_PATTERN, "Use 2–10 capital letters or digits, like API or WEB2"),
  description: z.string().trim().max(1000, "Use 1,000 characters or fewer"),
  private: z.boolean(),
  leadId: z.string().nullable(),
});
type Values = z.infer<typeof schema>;

const MESSAGES: CodeMessages<Values> = {
  PROJECT_KEY_ALREADY_EXISTS: {
    field: "key",
    message: "Another project in this workspace uses this key. Try a different one.",
  },
  INVALID_PROJECT_LEAD: { field: "leadId", message: "Choose someone in this workspace." },
};

export function CreateProjectDialog({
  workspaceId,
  children,
}: {
  workspaceId: string;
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
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>
            A project holds tasks. Its key starts every task ID, like API-142.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted per opening: a fresh form and a fresh Idempotency-Key each time. */}
        {open && <CreateProjectForm workspaceId={workspaceId} />}
      </DialogContent>
    </Dialog>
  );
}

function CreateProjectForm({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate();
  const members = useWorkspaceMembers(workspaceId);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", key: "", description: "", private: false, leadId: null },
  });
  // One per user action: a double click, or a retry after a lost response, can't make two.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  // The key follows the name until the user edits it.
  const keyTouched = useRef(false);
  const create = useCreateProject(workspaceId, {
    onSuccess: (project) => {
      void navigate({
        to: "/w/$workspaceId/projects/$projectId",
        params: { workspaceId, projectId: project.id },
      });
    },
    onError: (error) => {
      applyServerErrors(form, error, MESSAGES);
    },
  });
  const busy = create.isPending || create.isSuccess;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit((values) => {
          if (busy) return;
          create.mutate({
            idempotencyKey,
            values: {
              name: values.name,
              key: values.key,
              visibility: values.private ? "PRIVATE" : "WORKSPACE",
              ...(values.description ? { description: values.description } : {}),
              ...(values.leadId ? { leadId: values.leadId } : {}),
            },
          });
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
              <FieldLabel htmlFor="project-name">Name</FieldLabel>
              <Input
                {...field}
                id="project-name"
                autoComplete="off"
                placeholder="Platform API…"
                aria-invalid={fieldState.invalid}
                onChange={(event) => {
                  field.onChange(event);
                  if (!keyTouched.current) {
                    form.setValue("key", suggestKey(event.target.value), {
                      shouldValidate: form.formState.isSubmitted,
                    });
                  }
                }}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="key"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="project-key">Key</FieldLabel>
              <Input
                {...field}
                id="project-key"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="characters"
                maxLength={10}
                className="w-40 font-mono uppercase"
                aria-invalid={fieldState.invalid}
                aria-describedby="project-key-help"
                onChange={(event) => {
                  keyTouched.current = true;
                  field.onChange(event.target.value.toUpperCase());
                }}
              />
              <FieldDescription id="project-key-help">
                2–10 capital letters or digits. It can't be changed later.
              </FieldDescription>
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="description"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="project-description">
                Description <span className="font-normal text-muted-foreground">(optional)</span>
              </FieldLabel>
              <Textarea
                {...field}
                id="project-description"
                rows={3}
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
                id="project-lead"
                members={members.data}
                value={field.value}
                onChange={field.onChange}
                hint="Without one, you lead it."
              />
              <FieldError errors={[fieldState.error]} />
            </div>
          )}
        />
        <Controller
          name="private"
          control={form.control}
          render={({ field }) => (
            <PrivateField id="project-private" checked={field.value} onChange={field.onChange} />
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={create.error} />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={busy}>
          {busy && <Spinner data-icon="inline-start" />}
          Create project
        </Button>
      </DialogFooter>
    </form>
  );
}
