import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo, useState, type ReactNode } from "react";
import { Controller, useForm, type Control } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { showToast } from "@/components/states/notify-problem";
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
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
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
import { useWorkspaceMembers } from "@/features/projects/api";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  type CustomField,
  type Project,
} from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";
import { PRIORITY_LABEL, STATUS_LABEL, TYPE_LABEL } from "@/lib/task-labels";

import { useCreateTask, useCustomFields, type NewTask } from "./api";
import { CustomFieldControl } from "./custom-field-control";
import { endOfDay } from "./task-form";

// Subtasks need a parent: they're made from their parent task (M9), not here.
const CREATE_TYPES = ["TASK", "BUG", "EPIC"] as const;
const NONE = "__none";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_FIELDS: CustomField[] = [];

// Limits match the backend's createTaskSchema.
const baseSchema = z.object({
  title: z.string().trim().min(1, "Give the task a title").max(255, "Use 255 characters or fewer"),
  issueType: z.enum(CREATE_TYPES),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  assigneeId: z.string().nullable(),
  dueDate: z.string().refine((v) => v === "" || DATE.test(v), "Enter a date"),
  estimate: z
    .string()
    .trim()
    .refine((v) => {
      if (v === "") return true;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 && n <= 9999.99;
    }, "Enter hours from 0 to 9,999.99"),
  description: z.string().trim().max(10_000, "Use 10,000 characters or fewer"),
  // A field the user hasn't touched is undefined.
  custom: z.record(z.string(), z.union([z.string(), z.array(z.string())]).optional()),
});
type Values = z.infer<typeof baseSchema>;

const MESSAGES: CodeMessages<Values> = {
  INVALID_ASSIGNEE: {
    field: "assigneeId",
    message: "This person isn't in the workspace any more. Choose someone else.",
  },
  UNKNOWN_CUSTOM_FIELD: {
    root: "This project's custom fields changed while the form was open. Close it and try again.",
  },
  INVALID_CUSTOM_FIELD_VALUE: {
    root: "A custom field's value wasn't accepted. Check the custom fields and try again.",
  },
  PROJECT_NOT_FOUND: {
    root: "This project isn't available any more. It may have been deleted or made private.",
  },
};

/** Required custom fields, and numbers that are numbers, checked before the request. */
function schemaFor(fields: CustomField[]) {
  return baseSchema.superRefine((values, ctx) => {
    for (const field of fields) {
      const value = values.custom[field.fieldKey];
      const empty = value === undefined || value === "" || (Array.isArray(value) && !value.length);
      if (field.isRequired && empty) {
        ctx.addIssue({
          code: "custom",
          path: ["custom", field.fieldKey],
          message: `${field.name} is required`,
        });
      } else if (field.fieldType === "NUMBER" && typeof value === "string" && value.trim()) {
        if (!Number.isFinite(Number(value))) {
          ctx.addIssue({
            code: "custom",
            path: ["custom", field.fieldKey],
            message: "Enter a number",
          });
        }
      }
    }
  });
}

/** The form's custom field values as the API takes them; empty ones are left out. */
function customValues(fields: CustomField[], custom: Values["custom"]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const value = custom[field.fieldKey];
    if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) continue;
    if (field.fieldType === "NUMBER" && typeof value === "string")
      out[field.fieldKey] = Number(value);
    else if (typeof value === "string") out[field.fieldKey] = value.trim();
    else out[field.fieldKey] = value;
  }
  return out;
}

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
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>
            In {project.name}. It gets the next {project.key} number.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted per opening: a fresh form and a fresh Idempotency-Key each time. */}
        {open && (
          <CreateTaskForm
            workspaceId={workspaceId}
            project={project}
            onDone={() => {
              setOpen(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateTaskForm({
  workspaceId,
  project,
  onDone,
}: {
  workspaceId: string;
  project: Project;
  onDone: () => void;
}) {
  const members = useWorkspaceMembers(workspaceId);
  const fields = useCustomFields(workspaceId, project.id).data ?? NO_FIELDS;
  const schema = useMemo(() => schemaFor(fields), [fields]);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      title: "",
      issueType: "TASK",
      status: "TODO",
      priority: "MEDIUM",
      assigneeId: null,
      dueDate: "",
      estimate: "",
      description: "",
      custom: {},
    },
  });
  // One per user action: a double click, or a retry after a lost response, can't make two.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const create = useCreateTask(workspaceId, {
    onSuccess: (task) => {
      showToast((toast) => toast.success(`${project.key}-${task.number} created`));
      onDone();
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
          const custom = customValues(fields, values.custom);
          const task: NewTask = {
            projectId: project.id,
            title: values.title,
            issueType: values.issueType,
            status: values.status,
            priority: values.priority,
            ...(values.assigneeId ? { assigneeId: values.assigneeId } : {}),
            ...(values.description ? { description: values.description } : {}),
            ...(values.dueDate ? { dueDate: endOfDay(values.dueDate) } : {}),
            ...(values.estimate ? { estimatedHours: Number(values.estimate) } : {}),
            ...(Object.keys(custom).length > 0 ? { customFieldValues: custom } : {}),
          };
          create.mutate({ idempotencyKey, values: task });
        })(event);
      }}
      className="flex flex-col gap-6"
    >
      <FieldGroup>
        <Controller
          name="title"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="task-title">Title</FieldLabel>
              <Input
                {...field}
                id="task-title"
                autoComplete="off"
                maxLength={255}
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <ChoiceField
            control={form.control}
            name="issueType"
            label="Type"
            options={CREATE_TYPES.map((t) => [t, TYPE_LABEL[t]])}
          />
          <ChoiceField
            control={form.control}
            name="status"
            label="Status"
            options={TASK_STATUSES.map((s) => [s, STATUS_LABEL[s]])}
          />
          <ChoiceField
            control={form.control}
            name="priority"
            label="Priority"
            options={TASK_PRIORITIES.map((p) => [p, PRIORITY_LABEL[p]])}
          />
          <Controller
            name="assigneeId"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="task-assignee">Assignee</FieldLabel>
                <Select
                  value={field.value ?? NONE}
                  onValueChange={(next) => {
                    field.onChange(next === NONE ? null : next);
                  }}
                  disabled={!members.data}
                >
                  <SelectTrigger
                    id="task-assignee"
                    className="w-full"
                    aria-invalid={fieldState.invalid}
                  >
                    <SelectValue placeholder="Loading members…" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Unassigned</SelectItem>
                    {members.data?.map((m) => (
                      <SelectItem key={m.userId} value={m.userId}>
                        {m.fullName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <Controller
            name="dueDate"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="task-due">
                  Due <span className="font-normal text-muted-foreground">(optional)</span>
                </FieldLabel>
                <Input {...field} id="task-due" type="date" aria-invalid={fieldState.invalid} />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <Controller
            name="estimate"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="task-estimate">
                  Estimate, hours{" "}
                  <span className="font-normal text-muted-foreground">(optional)</span>
                </FieldLabel>
                <Input
                  {...field}
                  id="task-estimate"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={9999.99}
                  step={0.25}
                  aria-invalid={fieldState.invalid}
                />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        </div>
        <Controller
          name="description"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="task-description">
                Description <span className="font-normal text-muted-foreground">(optional)</span>
              </FieldLabel>
              <Textarea
                {...field}
                id="task-description"
                rows={4}
                maxLength={10_000}
                className="max-h-64"
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        {fields.length > 0 && (
          <FieldSet>
            <FieldLegend variant="label">Custom fields</FieldLegend>
            <FieldGroup>
              {fields.map((f) => (
                <CustomFieldInput key={f.id} field={f} control={form.control} />
              ))}
            </FieldGroup>
          </FieldSet>
        )}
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
          Create task
        </Button>
      </DialogFooter>
    </form>
  );
}

function ChoiceField({
  control,
  name,
  label,
  options,
}: {
  control: Control<Values>;
  name: "issueType" | "status" | "priority";
  label: string;
  options: [string, string][];
}) {
  const id = `task-${name}`;
  return (
    <Controller
      name={name}
      control={control}
      render={({ field }) => (
        <Field>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Select value={field.value} onValueChange={field.onChange}>
            <SelectTrigger id={id} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map(([value, text]) => (
                <SelectItem key={value} value={value}>
                  {text}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
    />
  );
}

function CustomFieldInput({
  field: def,
  control,
}: {
  field: CustomField;
  control: Control<Values>;
}) {
  return (
    <Controller
      name={`custom.${def.fieldKey}`}
      control={control}
      render={({ field, fieldState }) => (
        <CustomFieldControl
          def={def}
          id={`task-cf-${def.fieldKey}`}
          name={field.name}
          value={field.value}
          onChange={field.onChange}
          onBlur={field.onBlur}
          inputRef={field.ref}
          error={fieldState.error}
        />
      )}
    />
  );
}
