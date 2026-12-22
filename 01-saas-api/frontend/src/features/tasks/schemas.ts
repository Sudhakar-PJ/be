import { z } from "zod";

import { TASK_STATUSES, taskRelationSchema, taskSchema, type Task } from "@/lib/api/responses";
import type { TaskStatus } from "@/lib/api/types";

/*
 * Response shapes this feature reads beyond the shared ones in `lib/api/responses.ts`: a
 * page's total, the board's columns, and the task a relation points at. Kept here so the
 * shared file stays as it is.
 */

function envelope<T extends z.ZodType>(data: T) {
  return z.object({ status: z.literal("success"), data });
}

/** `total` comes back when the request asked for it (`includeTotal=true`, and the board). */
const pageInfoSchema = z.object({
  hasNextPage: z.boolean(),
  endCursor: z.string().nullable(),
  total: z.number().int().optional(),
});
export type PageInfo = z.infer<typeof pageInfoSchema>;

export const taskPageResponse = envelope(
  z.object({ items: z.array(taskSchema), pageInfo: pageInfoSchema }),
);
export type TaskPage = z.infer<typeof taskPageResponse>["data"];

/** GET /tasks/board: the first page of every status column, in board order. */
export const boardResponse = envelope(
  z.object({
    columns: z.array(
      z.object({
        status: z.enum(TASK_STATUSES),
        items: z.array(taskSchema),
        pageInfo: pageInfoSchema,
      }),
    ),
  }),
);

export interface BoardColumnData {
  items: Task[];
  pageInfo: PageInfo;
}
/** The board as the app keeps it: every status, even one the answer left out. */
export type Board = Record<TaskStatus, BoardColumnData>;

/** A relation as listed for a task: with the task at the other end. */
export const relationWithOtherSchema = taskRelationSchema.extend({
  otherTask: z
    .object({
      id: z.string(),
      number: z.number(),
      title: z.string(),
      status: z.enum(TASK_STATUSES),
      projectId: z.string(),
      projectKey: z.string(),
    })
    .optional(),
});
export type ListedRelation = z.infer<typeof relationWithOtherSchema>;
export const listedRelationsResponse = envelope(
  z.object({ relations: z.array(relationWithOtherSchema) }),
);
