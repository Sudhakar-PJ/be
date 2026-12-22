import { z } from "zod";
import { type PaginatedResult } from "../../lib/pagination";

export const TASK_STATUSES = [
  "BACKLOG",
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "DONE",
  "CANCELED",
] as const;

export const TASK_PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW"] as const;

export const ISSUE_TYPES = ["EPIC", "TASK", "BUG", "SUBTASK"] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type IssueType = (typeof ISSUE_TYPES)[number];

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 1. Create Task Schema
export const createTaskSchema = z.object({
  body: z
    .object({
      projectId: z.string().uuid("Invalid project ID. Must be a valid UUID."),
      title: z
        .string({ required_error: "Task title is required" })
        .trim()
        .min(1, "Task title cannot be empty")
        .max(255, "Task title cannot exceed 255 characters"),
      description: z
        .string()
        .trim()
        .max(10000, "Description cannot exceed 10,000 characters")
        .optional(),
      status: z.enum(TASK_STATUSES).default("TODO"),
      priority: z.enum(TASK_PRIORITIES).default("MEDIUM"),
      assigneeId: z.string().uuid("Invalid assignee ID. Must be a valid UUID.").optional(),
      issueType: z.enum(ISSUE_TYPES).default("TASK"),
      parentTaskId: z.string().uuid("Invalid parent task ID. Must be a valid UUID.").optional(),
      startDate: z.string().datetime({ offset: true }).optional(),
      dueDate: z.string().datetime({ offset: true }).optional(),
      estimatedHours: z.number().min(0).max(9999.99).optional(),
      customFieldValues: z.record(z.string(), z.unknown()).optional(),
    })
    .superRefine((data, ctx) => {
      if (data.issueType === "EPIC" && data.parentTaskId !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["parentTaskId"],
          message: "An EPIC cannot have a parentTaskId",
        });
      }
      if (data.issueType === "SUBTASK" && data.parentTaskId === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["parentTaskId"],
          message: "A SUBTASK must specify a parentTaskId",
        });
      }
      if (data.startDate && data.dueDate && new Date(data.dueDate) < new Date(data.startDate)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["dueDate"],
          message: "dueDate must be greater than or equal to startDate",
        });
      }
    }),
  customField: z
    .string()
    .trim()
    .max(1000)
    .refine((val) => {
      try {
        const parsed: unknown = JSON.parse(val);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
      } catch {
        return false;
      }
    }, "customField must be a valid JSON object")
    .optional(),
});

// 2. Update Task Schema (Enforces Optimistic Concurrency Control with 'version')
export const updateTaskSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid task ID. Must be a valid UUID."),
  }),
  body: z
    .object({
      version: z
        .number({
          required_error: "Current task 'version' is required for optimistic concurrency control",
        })
        .int("Version must be an integer")
        .min(1, "Version must be at least 1")
        .optional(),
      title: z
        .string()
        .trim()
        .min(1, "Task title cannot be empty")
        .max(255, "Task title cannot exceed 255 characters")
        .optional(),
      description: z
        .string()
        .trim()
        .max(10000, "Description cannot exceed 10,000 characters")
        .nullable()
        .optional(),
      status: z.enum(TASK_STATUSES).optional(),
      priority: z.enum(TASK_PRIORITIES).optional(),
      assigneeId: z.string().uuid("Invalid assignee ID").nullable().optional(),
      issueType: z.enum(ISSUE_TYPES).optional(),
      parentTaskId: z.string().uuid("Invalid parent task ID").nullable().optional(),
      startDate: z.string().datetime({ offset: true }).nullable().optional(),
      dueDate: z.string().datetime({ offset: true }).nullable().optional(),
      estimatedHours: z.number().min(0).max(9999.99).nullable().optional(),
      loggedHours: z.number().min(0).max(9999.99).optional(),
      customFieldValues: z.record(z.string(), z.unknown()).optional(),
      /**
       * Where the card goes in its board column (the new one, when status changes too): right
       * after `above`, right before `below`. Either may be left out to mean "whatever is next
       * to the other one"; both null puts it at the top.
       */
      boardPlacement: z
        .object({
          above: z.string().uuid("Invalid task ID").nullable().optional(),
          below: z.string().uuid("Invalid task ID").nullable().optional(),
        })
        .strict()
        .optional(),
    })
    .refine(
      (data) => {
        const { version: _version, ...updates } = data;
        return Object.keys(updates).length > 0;
      },
      {
        message: "At least one mutable field must be provided for update",
      },
    ),
  customField: z
    .string()
    .trim()
    .max(1000)
    .refine((val) => {
      try {
        const parsed: unknown = JSON.parse(val);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
      } catch {
        return false;
      }
    }, "customField must be a valid JSON object")
    .optional(),
});

// 3. Task ID Route Param Schema
export const taskIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid task ID. Must be a valid UUID."),
  }),
});

// 4. Keyset Query Parameter Schema (Multi-Dimensional Filtering)
/**
 * One value or several: `status=TODO,IN_PROGRESS` (a repeated parameter keeps only its last
 * value: hpp). Order and
 * duplicates don't matter.
 */
function enumList<const T extends readonly [string, ...string[]]>(values: T) {
  return z
    .union([z.string(), z.array(z.string())])
    .transform((raw) =>
      (Array.isArray(raw) ? raw : [raw])
        .flatMap((part) => part.split(","))
        .map((part) => part.trim())
        .filter((part) => part.length > 0),
    )
    .pipe(z.array(z.enum(values)).min(1).max(values.length))
    .transform((list) => [...new Set(list)]);
}

/** At most this many assignees in one filter. */
export const ASSIGNEE_FILTER_MAX = 50;

/**
 * Who the task is assigned to, one or several: `me`, `unassigned` or a member's user ID, as a
 * comma list. A task matches when its assignee is any of them. (An array is accepted too, but
 * hpp keeps only the last of a repeated parameter, so the comma list is the documented form.)
 */
const assigneeList = z
  .union([z.string(), z.array(z.string())])
  .transform((raw) =>
    (Array.isArray(raw) ? raw : [raw])
      .flatMap((part) => part.split(","))
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
  )
  .pipe(
    z
      .array(
        z
          .string()
          .refine(
            (val) => val === "me" || val === "unassigned" || uuidRegex.test(val),
            "assignee must be 'me', 'unassigned', or a valid UUID",
          ),
      )
      .min(1, "assignee cannot be empty")
      .max(ASSIGNEE_FILTER_MAX, `assignee takes at most ${ASSIGNEE_FILTER_MAX} values`),
  )
  .transform((list) => [...new Set(list.map((v) => (uuidRegex.test(v) ? v.toLowerCase() : v)))]);

/** Limits of the `customFieldAny` filter: fields, options per field, characters. */
export const CUSTOM_FIELD_ANY_MAX_FIELDS = 10;
export const CUSTOM_FIELD_ANY_MAX_OPTIONS = 20;

const customFieldOption = z.union([z.string().min(1).max(200), z.number().finite(), z.boolean()]);

/**
 * `customFieldAny={"size":["S","M"],"team":["web"]}`: a task matches when, for every field
 * named, its value is any of the options listed (OR within a field, AND across fields). A
 * multi-select value matches when its array holds any of them. ANDed with `customField`.
 */
const customFieldAnySchema = z
  .string()
  .trim()
  .max(2000, "customFieldAny cannot exceed 2,000 characters")
  .transform((val, ctx) => {
    try {
      return JSON.parse(val) as unknown;
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "customFieldAny must be valid JSON" });
      return z.NEVER;
    }
  })
  .pipe(
    z
      .record(
        z.string().min(1).max(64),
        z.array(customFieldOption).min(1).max(CUSTOM_FIELD_ANY_MAX_OPTIONS),
        {
          invalid_type_error:
            "customFieldAny must be a JSON object of field keys to arrays of options",
        },
      )
      .refine((obj) => Object.keys(obj).length > 0, "customFieldAny needs at least one field")
      .refine(
        (obj) => Object.keys(obj).length <= CUSTOM_FIELD_ANY_MAX_FIELDS,
        `customFieldAny takes at most ${CUSTOM_FIELD_ANY_MAX_FIELDS} fields`,
      ),
  );

/** How GET /tasks orders its pages. Each has its own cursor. */
export const TASK_SORTS = ["newest", "oldest", "priority", "dueDate", "updated", "board"] as const;
export type TaskSort = (typeof TASK_SORTS)[number];

export const listTasksQuerySchema = z.object({
  query: z.object({
    projectId: z.string().uuid("Invalid project ID").optional(),
    status: enumList(TASK_STATUSES).optional(),
    priority: enumList(TASK_PRIORITIES).optional(),
    issueType: enumList(ISSUE_TYPES).optional(),
    sort: z.enum(TASK_SORTS).default("newest"),
    includeTotal: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .default("false"),
    parentTaskId: z.string().uuid("Invalid parent task ID").optional(),
    assignee: assigneeList.optional(),
    reporter: z.string().uuid("Invalid reporter ID").optional(),
    dueBefore: z.string().datetime({ offset: true }).optional(),
    dueAfter: z.string().datetime({ offset: true }).optional(),
    search: z.string().trim().max(200, "Search query cannot exceed 200 characters").optional(),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    customField: z
      .string()
      .trim()
      .max(1000)
      .refine((val) => {
        try {
          const parsed: unknown = JSON.parse(val);
          return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
        } catch {
          return false;
        }
      }, "customField must be a valid JSON object")
      .optional(),
    customFieldAny: customFieldAnySchema.optional(),
  }),
});

// Inferred TypeScript Types
export type CreateTaskInput = z.infer<typeof createTaskSchema>["body"];
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>["body"];
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>["query"];

/**
 * GET /tasks/board: the first page of every status column of one project, in board order,
 * with the list's other filters. Later pages: GET /tasks?status=<column>&sort=board&cursor=.
 */
export const boardQuerySchema = z.object({
  query: listTasksQuerySchema.shape.query
    .omit({
      projectId: true,
      status: true,
      sort: true,
      includeTotal: true,
      cursor: true,
      limit: true,
    })
    .extend({
      projectId: z.string().uuid("Invalid project ID"),
      limit: z.coerce.number().int().min(1).max(50).default(20),
    }),
});

export type BoardQuery = z.infer<typeof boardQuerySchema>["query"];

export interface TaskResponse {
  id: string;
  tenantId: string;
  projectId: string;
  number: number;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  issueType: IssueType;
  parentTaskId: string | null;
  assigneeId: string | null;
  createdBy: string;
  customFieldValues: Record<string, unknown>;
  startDate: string | null;
  dueDate: string | null;
  estimatedHours: number | null;
  loggedHours: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskProgressSummary {
  total: number;
  done: number;
  canceled: number;
  percentComplete: number;
}

export interface SubtasksResponse {
  parentId: string;
  progress: TaskProgressSummary;
  items: TaskResponse[];
}

export type PaginatedTasksResponse = PaginatedResult<TaskResponse>;

export const listTaskActivityQuerySchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid task ID. Must be a valid UUID."),
  }),
  query: z.object({
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
});

export type ListTaskActivityQuery = z.infer<typeof listTaskActivityQuerySchema>["query"];
