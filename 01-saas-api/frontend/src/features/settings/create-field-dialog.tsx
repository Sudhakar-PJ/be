import { zodResolver } from "@hookform/resolvers/zod";
import { useState, type ReactNode } from "react";
import { Controller, useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { CUSTOM_FIELD_TYPES, type CustomField } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useCreateCustomField } from "./api";
import { optionLines, optionsProblem } from "./field-options";
import { FIELD_TYPE_LABEL } from "./labels";
import { ALL_PROJECTS, ProjectPicker } from "./project-picker";

const ALL = ALL_PROJECTS;
const KEY = /^[a-z][a-z0-9_]*$/;

const schema = z
  .object({
    name: z.string().trim().min(1, "Enter a name").max(50, "Use 50 characters or fewer"),
    fieldKey: z
      .string()
      .trim()
      .min(1, "Enter a key")
      .max(50, "Use 50 characters or fewer")
      .regex(KEY, "Start with a lowercase letter; then lowercase letters, digits or _"),
    fieldType: z.enum(CUSTOM_FIELD_TYPES),
    options: z.string(),
    scope: z.string(),
    isRequired: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.fieldType !== "DROPDOWN" && values.fieldType !== "MULTI_SELECT") return;
    const problem = optionsProblem(optionLines(values.options));
    if (problem) ctx.addIssue({ code: "custom", path: ["options"], message: problem });
  });
type Values = z.infer<typeof schema>;

const TAKEN = "Another field on these tasks already uses this key.";

const MESSAGES: CodeMessages<Values> = {
  CUSTOM_FIELD_KEY_TAKEN: { field: "fieldKey", message: TAKEN },
  PROJECT_NOT_FOUND: { field: "scope", message: "That project was deleted. Choose another." },
};

/** "Story points" → "story_points": a valid key while the user hasn't typed their own. */
function toKey(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, 50);
}

/**
 * Two fields with one key on the same tasks would read and write the same value, so a
 * workspace-wide key clashes with every field and a project's key with workspace-wide ones
 * and that project's. The API refuses a clash (CUSTOM_FIELD_KEY_TAKEN); checking here first
 * saves a round trip.
 */
function keyTaken(existing: readonly CustomField[], key: string, projectId: string | null) {
  return existing.some(
    (f) =>
      f.fieldKey.toLowerCase() === key.toLowerCase() &&
      (projectId === null || f.projectId === null || f.projectId === projectId),
  );
}

export function CreateFieldDialog({
  workspaceId,
  existing,
  children,
}: {
  workspaceId: string;
  existing: readonly CustomField[] | undefined;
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
          <DialogTitle>New custom field</DialogTitle>
          <DialogDescription>
            The key, type and where it applies can't be changed later. The name, options and whether
            it's required can.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <CreateFieldForm
            workspaceId={workspaceId}
            existing={existing ?? []}
            onDone={() => {
              setOpen(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateFieldForm({
  workspaceId,
  existing,
  onDone,
}: {
  workspaceId: string;
  existing: readonly CustomField[];
  onDone: () => void;
}) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      fieldKey: "",
      fieldType: "TEXT",
      options: "",
      scope: ALL,
      isRequired: false,
    },
  });
  const create = useCreateCustomField(workspaceId, {
    onSuccess: ({ name }) => {
      onDone();
      showToast((toast) => toast.success(`Field “${name}” created`));
    },
    onError: (error) => {
      applyServerErrors(form, error, MESSAGES);
    },
  });
  const fieldType = useWatch({ control: form.control, name: "fieldType" });
  const hasOptions = fieldType === "DROPDOWN" || fieldType === "MULTI_SELECT";

  const onSubmit = form.handleSubmit((values) => {
    const projectId = values.scope === ALL ? null : values.scope;
    if (keyTaken(existing, values.fieldKey, projectId)) {
      form.setError("fieldKey", { message: TAKEN }, { shouldFocus: true });
      return;
    }
    create.mutate({
      ...(projectId ? { projectId } : {}),
      name: values.name,
      fieldKey: values.fieldKey,
      fieldType: values.fieldType,
      ...(hasOptions ? { options: optionLines(values.options) } : {}),
      isRequired: values.isRequired,
    });
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
      <FieldGroup>
        <Controller
          name="name"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="field-name">Name</FieldLabel>
              <Input
                {...field}
                onChange={(event) => {
                  field.onChange(event);
                  // The key follows the name until the user types their own.
                  if (!form.getFieldState("fieldKey").isDirty) {
                    form.setValue("fieldKey", toKey(event.target.value));
                  }
                }}
                id="field-name"
                autoComplete="off"
                maxLength={50}
                placeholder="Story points…"
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="fieldKey"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="field-key">Key</FieldLabel>
              <Input
                {...field}
                id="field-key"
                autoComplete="off"
                spellCheck={false}
                maxLength={50}
                className="font-mono"
                aria-invalid={fieldState.invalid}
                aria-describedby="field-key-hint"
              />
              <FieldDescription id="field-key-hint">
                Used in the API and in filter links.
              </FieldDescription>
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <TypeAndScope form={form} workspaceId={workspaceId} />
        {hasOptions && (
          <Controller
            name="options"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="field-options">Options</FieldLabel>
                <Textarea
                  {...field}
                  id="field-options"
                  rows={5}
                  className="max-h-60"
                  placeholder={"Staging\nProduction…"}
                  aria-invalid={fieldState.invalid}
                  aria-describedby="field-options-hint"
                />
                <FieldDescription id="field-options-hint">
                  One per line, up to 100.
                </FieldDescription>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        )}
        <Controller
          name="isRequired"
          control={form.control}
          render={({ field }) => (
            <Field orientation="horizontal">
              <Checkbox
                id="field-required"
                checked={field.value}
                onCheckedChange={(next) => {
                  field.onChange(next === true);
                }}
              />
              <FieldContent>
                <FieldLabel htmlFor="field-required">Required</FieldLabel>
                <FieldDescription>
                  New tasks need a value. Tasks that already exist aren't affected.
                </FieldDescription>
              </FieldContent>
            </Field>
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={create.error} />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={create.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending && <Spinner data-icon="inline-start" />}
          Create field
        </Button>
      </DialogFooter>
    </form>
  );
}

function TypeAndScope({ form, workspaceId }: { form: UseFormReturn<Values>; workspaceId: string }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Controller
        name="fieldType"
        control={form.control}
        render={({ field }) => (
          <Field>
            <FieldLabel htmlFor="field-type">Type</FieldLabel>
            <Select value={field.value} onValueChange={field.onChange}>
              <SelectTrigger id="field-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CUSTOM_FIELD_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {FIELD_TYPE_LABEL[type]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
      />
      <Controller
        name="scope"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid || undefined}>
            <FieldLabel htmlFor="field-scope">Applies to</FieldLabel>
            <ProjectPicker
              id="field-scope"
              workspaceId={workspaceId}
              value={field.value}
              onChange={field.onChange}
              invalid={fieldState.invalid}
            />
            <FieldError errors={[fieldState.error]} />
          </Field>
        )}
      />
    </div>
  );
}
