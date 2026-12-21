import { zodResolver } from "@hookform/resolvers/zod";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useCreateWorkspace } from "./api";
import { slugify } from "./slug";

// Limits match the backend's createTenantSchema.
const schema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Use at least 2 characters")
    .max(100, "Use 100 characters or fewer"),
  slug: z
    .string()
    .trim()
    .min(2, "Use at least 2 characters")
    .max(60, "Use 60 characters or fewer")
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Use lowercase letters, numbers and single hyphens, like harbor-labs",
    ),
});
type Values = z.infer<typeof schema>;

const MESSAGES: CodeMessages<Values> = {
  WORKSPACE_SLUG_TAKEN: {
    field: "slug",
    message: "Another workspace already uses this short name. Try a different one.",
  },
};

export function CreateWorkspaceForm({ autoFocus = false }: { autoFocus?: boolean }) {
  const navigate = useNavigate();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", slug: "" },
  });
  // The short name follows the name until the user edits it.
  const slugTouched = useRef(false);
  // One key per form: a retry of this create can't make a second workspace.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const create = useCreateWorkspace({
    onSuccess: (workspace) => {
      void navigate({ to: "/w/$workspaceId", params: { workspaceId: workspace.id } });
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
          create.mutate({ values, idempotencyKey });
        })(event);
      }}
      className="flex max-w-md flex-col gap-6"
    >
      <FieldGroup>
        <Controller
          name="name"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
              <Input
                {...field}
                id="workspace-name"
                autoComplete="organization"
                autoFocus={autoFocus}
                placeholder="Harbor Labs…"
                aria-invalid={fieldState.invalid}
                onChange={(event) => {
                  field.onChange(event);
                  if (!slugTouched.current) {
                    form.setValue("slug", slugify(event.target.value), {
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
          name="slug"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="workspace-slug">Short name</FieldLabel>
              <Input
                {...field}
                id="workspace-slug"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
                className="font-mono"
                aria-invalid={fieldState.invalid}
                aria-describedby="workspace-slug-help"
                onChange={(event) => {
                  slugTouched.current = true;
                  field.onChange(event);
                }}
              />
              <FieldDescription id="workspace-slug-help">
                Lowercase letters, numbers and hyphens. Unique across Docket.
              </FieldDescription>
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={create.error} />
      <Button type="submit" disabled={busy} className="self-start">
        {busy && <Spinner data-icon="inline-start" />}
        Create workspace
      </Button>
    </form>
  );
}
