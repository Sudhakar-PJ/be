import { zodResolver } from "@hookform/resolvers/zod";
import { Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Controller, useForm, type UseFormReturn } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { UnsavedChangesGuard } from "@/components/forms/unsaved-changes-guard";
import { ErrorState } from "@/components/states/error-state";
import { notifyProblem, showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useProjectAccess } from "@/features/projects/access";
import { useWorkspaceMembers } from "@/features/projects/api";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import { isApiProblem, type ApiProblem } from "@/lib/api/problem";
import {
  ISSUE_TYPES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type CustomField,
  type Project,
  type Task,
  type WorkspaceMember,
} from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";
import { PRIORITY_LABEL, STATUS_LABEL, TYPE_LABEL } from "@/lib/task-labels";

import { useCustomFields } from "./api";
import { ConflictView, type Conflict } from "./conflict-view";
import { CustomFieldControl } from "./custom-field-control";
import {
  useDeleteTask,
  useFetchLatestTask,
  useRestoreTask,
  useTask,
  useUpdateTask,
} from "./detail-api";
import {
  changesBetween,
  getField,
  merge,
  mergeFields,
  same,
  taskToValues,
  type TaskValues,
} from "./task-form";
import { TaskActivity } from "./task-activity";
import { TaskName } from "./task-name";
import { TaskPicker } from "./task-picker";
import { TaskRelations } from "./task-relations";
import { TaskSubtasks, type TaskLinkComponent } from "./task-subtasks";

const NONE = "__none";
const UPDATED = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const hours = (message: string) =>
  z
    .string()
    .trim()
    .refine((v) => {
      if (v === "") return true;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 && n <= 9999.99;
    }, message);

// Limits match the backend's updateTaskSchema.
const baseSchema = z.object({
  title: z.string().trim().min(1, "Give the task a title").max(255, "Use 255 characters or fewer"),
  description: z.string().trim().max(10_000, "Use 10,000 characters or fewer"),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  issueType: z.enum(ISSUE_TYPES),
  assigneeId: z.string().nullable(),
  parentTaskId: z.string().nullable(),
  dueDate: z.string().refine((v) => v === "" || DATE.test(v), "Enter a date"),
  estimate: hours("Enter hours from 0 to 9,999.99"),
  logged: hours("Enter hours from 0 to 9,999.99"),
  custom: z.record(z.string(), z.union([z.string(), z.array(z.string())]).optional()),
});

function schemaFor(fields: readonly CustomField[]) {
  return baseSchema.superRefine((values, ctx) => {
    if (values.issueType === "SUBTASK" && !values.parentTaskId) {
      ctx.addIssue({
        code: "custom",
        path: ["parentTaskId"],
        message: "A subtask needs a parent task",
      });
    }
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

const MESSAGES: CodeMessages<TaskValues> = {
  OPEN_SUBTASKS_EXIST: {
    field: "status",
    message: "Its subtasks aren't all done. Finish or cancel them first.",
  },
  INVALID_ISSUE_TYPE_CHANGE: {
    field: "issueType",
    message: "This task has subtasks, so it can't become a subtask itself.",
  },
  INVALID_PARENT_ISSUE_TYPE: {
    field: "parentTaskId",
    message: "A subtask can't have subtasks. Choose another parent.",
  },
  CROSS_PROJECT_PARENT_MISMATCH: {
    field: "parentTaskId",
    message: "The parent must be in this project.",
  },
  CIRCULAR_HIERARCHY_DETECTED: {
    field: "parentTaskId",
    message: "That task sits under this one, so it can't be its parent. Choose another.",
  },
  PARENT_TASK_NOT_FOUND: {
    field: "parentTaskId",
    message: "That task isn't available any more. Choose another parent.",
  },
  INVALID_ASSIGNEE: {
    field: "assigneeId",
    message: "This person isn't in the workspace any more. Choose someone else.",
  },
  UNKNOWN_CUSTOM_FIELD: {
    root: "This project's custom fields changed while you were editing. Reload the task and try again.",
  },
  INVALID_CUSTOM_FIELD_VALUE: {
    root: "A custom field's value wasn't accepted. Check the custom fields and try again.",
  },
};

/** The answers that mean "someone else saved first": show the conflict, never overwrite. */
const CONFLICT_CODES = new Set([
  "PRECONDITION_FAILED",
  "TASK_CONCURRENCY_CONFLICT",
  "VERSION_MISMATCH",
]);

/**
 * A task, editable in place: its fields, subtasks, links and history. Used by the side sheet
 * on the task list and by the task's own page.
 */
export function TaskDetail({
  workspaceId,
  project,
  taskId,
  TaskLink,
  onDeleted,
  actions,
}: {
  workspaceId: string;
  project: Project;
  taskId: string;
  TaskLink: TaskLinkComponent;
  /** After the task moves to the trash: close the sheet, or leave the page. */
  onDeleted: () => void;
  /** Extra header actions (the sheet's "Open as page"). */
  actions?: ReactNode;
}) {
  const task = useTask(workspaceId, taskId);
  const fields = useCustomFields(workspaceId, project.id);
  const members = useWorkspaceMembers(workspaceId);

  if (task.isError) {
    if (isApiProblem(task.error) && task.error.code === "TASK_NOT_FOUND") {
      return (
        <div className="flex flex-col gap-1 py-6">
          <p className="font-medium">This task isn't available</p>
          <p className="text-sm text-muted-foreground">
            It may have been moved to the trash, or you no longer have access to it.
          </p>
        </div>
      );
    }
    return <ErrorState error={task.error} onRetry={() => void task.refetch()} />;
  }
  if (fields.isError) {
    return <ErrorState error={fields.error} onRetry={() => void fields.refetch()} />;
  }
  if (!task.data || !fields.data) {
    return (
      <div role="status" className="flex flex-col gap-3" aria-busy="true">
        <span className="sr-only">Loading task…</span>
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (task.data.projectId !== project.id) {
    // A link with the wrong project: don't edit it against this project's fields.
    return (
      <div className="flex flex-col gap-1 py-6">
        <p className="font-medium">This task isn't in {project.name}</p>
        <p className="text-sm text-muted-foreground">Open it from its own project instead.</p>
      </div>
    );
  }
  return (
    <LoadedTask
      // A different task is a different form.
      key={task.data.id}
      workspaceId={workspaceId}
      project={project}
      task={task.data}
      fields={fields.data}
      members={members.data}
      TaskLink={TaskLink}
      onDeleted={onDeleted}
      actions={actions}
    />
  );
}

function LoadedTask({
  workspaceId,
  project,
  task,
  fields,
  members,
  TaskLink,
  onDeleted,
  actions,
}: {
  workspaceId: string;
  project: Project;
  task: Task;
  fields: CustomField[];
  members: WorkspaceMember[] | undefined;
  TaskLink: TaskLinkComponent;
  onDeleted: () => void;
  actions?: ReactNode;
}) {
  const access = useProjectAccess(workspaceId, project);
  const workspace = useCurrentWorkspace();
  const archived = project.status === "ARCHIVED";
  const canEdit = access.edit && !archived;
  const canDelete = !!workspace?.can.admin;
  const id = `${project.key}-${String(task.number)}`;

  const restore = useRestoreTask(workspaceId, {
    onSuccess: () => {
      showToast((toast) => toast.success(`${id} restored`));
    },
    onError: notifyProblem,
  });
  const remove = useDeleteTask(workspaceId, {
    onSuccess: (_data, deleted) => {
      onDeleted();
      showToast((toast) =>
        toast.success(`${id} moved to the trash`, {
          action: {
            label: "Undo",
            onClick: () => {
              restore.mutate(deleted);
            },
          },
        }),
      );
    },
    onError: notifyProblem,
  });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs">{id}</span>
          <span className="text-xs text-muted-foreground">
            v{task.version} · updated{" "}
            <time dateTime={task.updatedAt}>{UPDATED.format(new Date(task.updatedAt))}</time>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {actions}
          {canDelete && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={remove.isPending}
              onClick={() => {
                remove.mutate(task);
              }}
            >
              {remove.isPending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Trash2Icon data-icon="inline-start" />
              )}
              {/* Phones: the icon alone, still named for screen readers. */}
              <span className="sr-only sm:not-sr-only">Move to trash</span>
            </Button>
          )}
        </div>
      </div>
      {archived && (
        <p className="text-sm text-muted-foreground">
          This project is archived, so its tasks can't be changed.
        </p>
      )}
      <TaskForm
        workspaceId={workspaceId}
        project={project}
        task={task}
        fields={fields}
        members={members}
        canEdit={canEdit}
        TaskLink={TaskLink}
        // Moving the task to the trash closes it: nothing to keep then.
        leaving={remove.isPending || remove.isSuccess}
      />
      {task.issueType !== "SUBTASK" && (
        <TaskSubtasks
          workspaceId={workspaceId}
          task={task}
          projectKey={project.key}
          canEdit={canEdit}
          TaskLink={TaskLink}
        />
      )}
      <TaskRelations
        workspaceId={workspaceId}
        task={task}
        projectKey={project.key}
        canEdit={canEdit}
        TaskLink={TaskLink}
      />
      <TaskActivity workspaceId={workspaceId} taskId={task.id} members={members} />
    </div>
  );
}

/** Loads `draft` on top of `base`, each difference marked as an edit. */
function loadDraft(
  form: UseFormReturn<TaskValues>,
  base: TaskValues,
  draft: TaskValues,
  fields: readonly CustomField[],
) {
  form.reset(base);
  for (const field of mergeFields(fields)) {
    const value = getField(draft, field);
    if (!same(getField(base, field), value)) {
      form.setValue(field as never, value as never, { shouldDirty: true });
    }
  }
}

function TaskForm({
  workspaceId,
  project,
  task,
  fields,
  members,
  canEdit,
  TaskLink,
  leaving,
}: {
  workspaceId: string;
  project: Project;
  task: Task;
  fields: CustomField[];
  members: WorkspaceMember[] | undefined;
  canEdit: boolean;
  TaskLink: TaskLinkComponent;
  leaving: boolean;
}) {
  /** The saved version the form's edits are based on (its If-Match). */
  const [base, setBase] = useState(task);
  const baseValues = useMemo(() => taskToValues(base, fields), [base, fields]);
  const schema = useMemo(() => schemaFor(fields), [fields]);
  const form = useForm<TaskValues>({ resolver: zodResolver(schema), defaultValues: baseValues });
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const fetchLatest = useFetchLatestTask(workspaceId, task.id);
  const { isDirty } = form.formState;

  const update = useUpdateTask(workspaceId, task.id, {
    onSuccess: (saved) => {
      setBase(saved);
      form.reset(taskToValues(saved, fields));
      setSavedAt(Date.now());
    },
    onError: async (error: ApiProblem) => {
      if (CONFLICT_CODES.has(error.code)) {
        try {
          const latest = await fetchLatest();
          const latestValues = taskToValues(latest, fields);
          const mine = form.getValues();
          setConflict({
            latest,
            latestValues,
            mine,
            merge: merge(baseValues, mine, latestValues, fields),
          });
        } catch (problem) {
          applyServerErrors(form, problem, MESSAGES);
        }
        return;
      }
      applyServerErrors(form, error, MESSAGES);
    },
  });

  // Someone else's save (or a refetch) shows up at once, unless the user is mid-edit: then
  // their edits stay, and saving shows the conflict.
  const stale = task.version > base.version;
  if (stale && !isDirty && !update.isPending && !conflict) setBase(task);
  // A new base fills an untouched form (an edited one keeps the user's values).
  useEffect(() => {
    if (!form.formState.isDirty) form.reset(baseValues);
  }, [baseValues, form]);

  /** Saves the form as an edit of `from` (the version it was based on). */
  const saveAgainst = (from: Task) =>
    form.handleSubmit((values) => {
      if (update.isPending) return;
      const fromValues = taskToValues(from, fields);
      const changes = changesBetween(fromValues, values, fields);
      if (Object.keys(changes).length === 0) {
        form.reset(fromValues);
        return;
      }
      setSavedAt(null);
      update.mutate({ version: from.version, changes });
    });
  const save = saveAgainst(base);

  // Unsaved edits (or a conflict still to settle) ask before they're thrown away.
  const guard = <UnsavedChangesGuard when={(isDirty || !!conflict) && !leaving} />;

  if (conflict) {
    return (
      <>
        {guard}
        <ConflictView
          conflict={conflict}
          project={project}
          fields={fields}
          members={members}
          workspaceId={workspaceId}
          onKeepTheirs={() => {
            setBase(conflict.latest);
            form.reset(conflict.latestValues);
            setConflict(null);
          }}
          onUseMerged={(merged: TaskValues) => {
            // The merge is now an edit of the latest version: save it against that.
            setBase(conflict.latest);
            loadDraft(form, conflict.latestValues, merged, fields);
            setConflict(null);
            void saveAgainst(conflict.latest)();
          }}
        />
      </>
    );
  }

  const disabled = !canEdit;
  return (
    <>
      {guard}
      <form
        noValidate
        aria-label="Task details"
        onSubmit={(event) => {
          void save(event);
        }}
        className="flex flex-col gap-4"
      >
        {/* Always mounted, so screen readers announce the warning when it appears. */}
        <div role="status" className="empty:hidden">
          {stale && isDirty && !update.isPending && (
            <p className="rounded-md border border-warning/40 bg-warning-subtle px-3 py-2 text-sm text-warning-text">
              Someone else saved this task while you were editing. Your changes are kept; when you
              save, you'll see both versions and choose.
            </p>
          )}
        </div>
        <FieldGroup>
          <Controller
            name="title"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="detail-title" className="sr-only">
                  Title
                </FieldLabel>
                <Textarea
                  {...field}
                  id="detail-title"
                  rows={1}
                  maxLength={255}
                  disabled={disabled}
                  aria-invalid={fieldState.invalid}
                  className="-mx-2 min-h-0 w-[calc(100%+1rem)] resize-none border-transparent px-2 text-lg dark:bg-transparent font-semibold shadow-none field-sizing-content hover:border-input disabled:opacity-100"
                  onKeyDown={(event) => {
                    // A title is one line: Enter saves.
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void save();
                    }
                  }}
                />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Choice
              form={form}
              name="status"
              label="Status"
              disabled={disabled}
              options={TASK_STATUSES.map((s) => [s, STATUS_LABEL[s]])}
            />
            <Choice
              form={form}
              name="priority"
              label="Priority"
              disabled={disabled}
              options={TASK_PRIORITIES.map((p) => [p, PRIORITY_LABEL[p]])}
            />
            <Choice
              form={form}
              name="issueType"
              label="Type"
              disabled={disabled}
              options={ISSUE_TYPES.map((t) => [t, TYPE_LABEL[t]])}
            />
            <Controller
              name="assigneeId"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid || undefined}>
                  <FieldLabel htmlFor="detail-assignee">Assignee</FieldLabel>
                  <Select
                    value={field.value ?? NONE}
                    disabled={disabled || !members}
                    onValueChange={(next) => {
                      field.onChange(next === NONE ? null : next);
                    }}
                  >
                    <SelectTrigger
                      id="detail-assignee"
                      className="w-full"
                      aria-invalid={fieldState.invalid}
                    >
                      <SelectValue placeholder="Loading members…" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Unassigned</SelectItem>
                      {field.value && members && !members.some((m) => m.userId === field.value) && (
                        <SelectItem value={field.value}>A former member</SelectItem>
                      )}
                      {members?.map((m) => (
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
              name="parentTaskId"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid || undefined} className="sm:col-span-2">
                  <FieldLabel htmlFor="detail-parent">Parent task</FieldLabel>
                  <div className="flex gap-2">
                    <div className="min-w-0 flex-1">
                      <TaskPicker
                        id="detail-parent"
                        workspaceId={workspaceId}
                        projectId={project.id}
                        projectKey={project.key}
                        label="Find a parent task"
                        placeholder="None"
                        disabled={disabled}
                        invalid={fieldState.invalid}
                        exclude={(other) => other.id === task.id || other.issueType === "SUBTASK"}
                        onPick={(other) => {
                          field.onChange(other.id);
                        }}
                      >
                        {field.value ? (
                          <TaskName
                            workspaceId={workspaceId}
                            taskId={field.value}
                            projectKey={project.key}
                          />
                        ) : undefined}
                      </TaskPicker>
                    </div>
                    {field.value && !disabled && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          field.onChange(null);
                        }}
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                  {field.value && (
                    <TaskLink
                      taskId={field.value}
                      className="self-start text-xs text-muted-foreground underline"
                    >
                      Open parent
                    </TaskLink>
                  )}
                  <FieldError errors={[fieldState.error]} />
                </Field>
              )}
            />
            <Controller
              name="dueDate"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid || undefined}>
                  <FieldLabel htmlFor="detail-due">Due</FieldLabel>
                  <Input
                    {...field}
                    id="detail-due"
                    type="date"
                    disabled={disabled}
                    aria-invalid={fieldState.invalid}
                  />
                  <FieldError errors={[fieldState.error]} />
                </Field>
              )}
            />
            <div className="grid grid-cols-2 gap-4">
              <HoursField form={form} name="estimate" label="Estimate, h" disabled={disabled} />
              <HoursField form={form} name="logged" label="Logged, h" disabled={disabled} />
            </div>
          </div>
          <Controller
            name="description"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="detail-description">Description</FieldLabel>
                <Textarea
                  {...field}
                  id="detail-description"
                  rows={5}
                  maxLength={10_000}
                  disabled={disabled}
                  placeholder={disabled ? "No description" : "Add a description"}
                  className="max-h-96"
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
                {fields.map((def) => (
                  <Controller
                    key={def.id}
                    name={`custom.${def.fieldKey}`}
                    control={form.control}
                    render={({ field, fieldState }) => (
                      <CustomFieldControl
                        def={def}
                        id={`detail-cf-${def.fieldKey}`}
                        name={field.name}
                        value={field.value}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        inputRef={field.ref}
                        error={fieldState.error}
                        disabled={disabled}
                      />
                    )}
                  />
                ))}
              </FieldGroup>
            </FieldSet>
          )}
        </FieldGroup>
        <FormRootError error={form.formState.errors.root?.server} problem={update.error} />
        {/* Always mounted (outside the swap below), so "Saved" is announced. */}
        <p role="status" className="min-h-5 text-sm text-muted-foreground empty:hidden">
          {savedAt && !isDirty && !update.isPending ? "Saved" : ""}
        </p>
        {canEdit && (isDirty || update.isPending) ? (
          <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t bg-background px-1 py-3">
            <span className="mr-auto text-sm text-muted-foreground">Unsaved changes</span>
            <Button
              type="button"
              variant="outline"
              disabled={update.isPending}
              onClick={() => {
                form.reset(baseValues);
              }}
            >
              Discard
            </Button>
            <Button type="submit" disabled={update.isPending}>
              {update.isPending && <Spinner data-icon="inline-start" />}
              Save changes
            </Button>
          </div>
        ) : null}
      </form>
    </>
  );
}

function Choice({
  form,
  name,
  label,
  options,
  disabled,
}: {
  form: UseFormReturn<TaskValues>;
  name: "status" | "priority" | "issueType";
  label: string;
  options: [string, string][];
  disabled: boolean;
}) {
  const id = `detail-${name}`;
  return (
    <Controller
      name={name}
      control={form.control}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Select value={field.value} onValueChange={field.onChange} disabled={disabled}>
            <SelectTrigger id={id} className="w-full" aria-invalid={fieldState.invalid}>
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
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}

function HoursField({
  form,
  name,
  label,
  disabled,
}: {
  form: UseFormReturn<TaskValues>;
  name: "estimate" | "logged";
  label: string;
  disabled: boolean;
}) {
  const id = `detail-${name}`;
  return (
    <Controller
      name={name}
      control={form.control}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Input
            {...field}
            id={id}
            type="number"
            inputMode="decimal"
            min={0}
            max={9999.99}
            step={0.25}
            disabled={disabled}
            aria-invalid={fieldState.invalid}
          />
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}
