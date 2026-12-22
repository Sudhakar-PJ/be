import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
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
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { CustomField } from "@/lib/api/responses";
import { applyServerErrors } from "@/lib/forms";

import { useUpdateCustomField, type CustomFieldChange } from "./api";
import { optionLines, optionsProblem } from "./field-options";
import { FIELD_TYPE_LABEL } from "./labels";

function hasOptions(field: CustomField) {
  return field.fieldType === "DROPDOWN" || field.fieldType === "MULTI_SELECT";
}

const schema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(50, "Use 50 characters or fewer"),
  options: z.string(),
  isRequired: z.boolean(),
});
type Values = z.infer<typeof schema>;

/** Name, options and "required". The key, type and scope stay: stored values depend on them. */
export function EditFieldDialog({
  workspaceId,
  field,
  onClose,
}: {
  workspaceId: string;
  field: CustomField | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={!!field}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
      >
        {field && (
          <>
            <DialogHeader>
              <DialogTitle className="break-words">Edit “{field.name}”</DialogTitle>
              <DialogDescription>
                {FIELD_TYPE_LABEL[field.fieldType]} field, key{" "}
                <span className="font-mono wrap-anywhere">{field.fieldKey}</span>. The key, type and
                where it applies can't change.
              </DialogDescription>
            </DialogHeader>
            <EditFieldForm
              key={field.id}
              workspaceId={workspaceId}
              field={field}
              onDone={onClose}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditFieldForm({
  workspaceId,
  field,
  onDone,
}: {
  workspaceId: string;
  field: CustomField;
  onDone: () => void;
}) {
  const withOptions = hasOptions(field);
  const form = useForm<Values>({
    resolver: zodResolver(
      schema.superRefine((values, ctx) => {
        if (!withOptions) return;
        const problem = optionsProblem(optionLines(values.options));
        if (problem) ctx.addIssue({ code: "custom", path: ["options"], message: problem });
      }),
    ),
    defaultValues: {
      name: field.name,
      options: (field.options ?? []).join("\n"),
      isRequired: field.isRequired,
    },
  });
  const update = useUpdateCustomField(workspaceId, {
    onSuccess: ({ name }) => {
      onDone();
      showToast((toast) => toast.success(`Field “${name}” saved`));
    },
    onError: (error) => {
      if (error.code === "CUSTOM_FIELD_NOT_FOUND") {
        onDone();
        showToast((toast) => toast.info("That field was deleted"));
        return;
      }
      if (error.code === "CUSTOM_FIELD_OPTION_IN_USE") {
        form.setError(
          "options",
          {
            type: error.code,
            message:
              error.detail ??
              "Tasks still use an option you removed. Change those tasks first, or keep it.",
          },
          { shouldFocus: true },
        );
        return;
      }
      applyServerErrors(form, error);
    },
  });

  const onSubmit = form.handleSubmit((values) => {
    const change: CustomFieldChange = {};
    if (values.name !== field.name) change.name = values.name;
    if (values.isRequired !== field.isRequired) change.isRequired = values.isRequired;
    if (withOptions) {
      const options = optionLines(values.options);
      if (options.join("\n") !== (field.options ?? []).join("\n")) change.options = options;
    }
    if (Object.keys(change).length === 0) {
      onDone();
      return;
    }
    update.mutate({ id: field.id, change });
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
      <FieldGroup>
        <Controller
          name="name"
          control={form.control}
          render={({ field: input, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="edit-field-name">Name</FieldLabel>
              <Input
                {...input}
                id="edit-field-name"
                autoComplete="off"
                maxLength={50}
                autoFocus
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        {withOptions && (
          <Controller
            name="options"
            control={form.control}
            render={({ field: input, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="edit-field-options">Options</FieldLabel>
                <Textarea
                  {...input}
                  id="edit-field-options"
                  rows={6}
                  className="max-h-60"
                  aria-invalid={fieldState.invalid}
                  aria-describedby="edit-field-options-hint"
                />
                <FieldDescription id="edit-field-options-hint">
                  One per line, up to 100, in the order menus show them. An option that tasks use
                  can't be removed or renamed until those tasks are changed.
                </FieldDescription>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        )}
        <Controller
          name="isRequired"
          control={form.control}
          render={({ field: input }) => (
            <Field orientation="horizontal">
              <Checkbox
                id="edit-field-required"
                checked={input.value}
                onCheckedChange={(next) => {
                  input.onChange(next === true);
                }}
              />
              <FieldContent>
                <FieldLabel htmlFor="edit-field-required">Required</FieldLabel>
                <FieldDescription>
                  New tasks need a value. Tasks that already exist aren't affected.
                </FieldDescription>
              </FieldContent>
            </Field>
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={update.error} />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={update.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" pending={update.isPending}>
          {update.isPending && <Spinner data-icon="inline-start" />}
          Save field
        </Button>
      </DialogFooter>
    </form>
  );
}
