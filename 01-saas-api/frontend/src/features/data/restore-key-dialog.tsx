import { zodResolver } from "@hookform/resolvers/zod";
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
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { PROJECT_KEY_PATTERN } from "@/features/projects/project-key";
import type { RestoredItem, TrashItem } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useRestore } from "./api";

const schema = z.object({
  key: z
    .string()
    .trim()
    .regex(PROJECT_KEY_PATTERN, "Use 2–10 capital letters or digits, like API or WEB2"),
});
type Values = z.infer<typeof schema>;

const MESSAGES: CodeMessages<Values> = {
  PROJECT_KEY_ALREADY_EXISTS: {
    field: "key",
    message: "Another project in this workspace uses this key. Try a different one.",
  },
};

/**
 * A trashed project whose key another project took since: restore it under a new key. The
 * project's tasks keep their numbers and take the new key (OLD-12 becomes NEW-12).
 */
export function RestoreKeyDialog({
  workspaceId,
  item,
  onRestored,
  onClose,
}: {
  workspaceId: string;
  item: TrashItem | null;
  onRestored: (item: TrashItem, restored: RestoredItem) => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Restore with a new key</DialogTitle>
          <DialogDescription>
            {/* While closing, item is already null. */}
            Another project now uses {item ? `the key ${item.projectKey}` : "this project's key"}.
            Choose a new one: its tasks keep their numbers and take the new key.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted per opening: a fresh form each time. */}
        {item && (
          <KeyForm key={item.id} workspaceId={workspaceId} item={item} onRestored={onRestored} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function KeyForm({
  workspaceId,
  item,
  onRestored,
}: {
  workspaceId: string;
  item: TrashItem;
  onRestored: (item: TrashItem, restored: RestoredItem) => void;
}) {
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { key: "" } });
  const restore = useRestore(workspaceId, {
    onSuccess: (restored) => {
      onRestored(item, restored);
    },
    onError: (error) => {
      applyServerErrors(form, error, MESSAGES);
    },
  });
  const pending = restore.isPending;

  return (
    <form
      noValidate
      onSubmit={(event) =>
        void form.handleSubmit((values) => {
          restore.mutate({ ...item, key: values.key });
        })(event)
      }
      className="flex flex-col gap-6"
    >
      <FieldGroup>
        <Controller
          name="key"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="restore-key">New key</FieldLabel>
              <Input
                {...field}
                id="restore-key"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="characters"
                maxLength={10}
                className="w-40 font-mono uppercase"
                aria-invalid={fieldState.invalid}
                aria-describedby="restore-key-help"
                onChange={(event) => {
                  field.onChange(event.target.value.toUpperCase());
                }}
              />
              <FieldDescription id="restore-key-help">
                2–10 capital letters or digits.
              </FieldDescription>
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={restore.error} />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending && <Spinner data-icon="inline-start" />}
          Restore
        </Button>
      </DialogFooter>
    </form>
  );
}
