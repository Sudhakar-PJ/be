import { z } from "zod";

export const RELATION_TYPES = ["BLOCKS", "BLOCKED_BY", "RELATES_TO", "DUPLICATES"] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const createTaskRelationSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid source task ID"),
  }),
  body: z.object({
    targetTaskId: z.string().uuid("Invalid target task ID"),
    relationType: z.enum(RELATION_TYPES),
  }),
});

export const deleteTaskRelationSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid task ID"),
    relationId: z.string().uuid("Invalid relation ID"),
  }),
});

export type CreateTaskRelationInput = z.infer<typeof createTaskRelationSchema>["body"];

export interface TaskRelationResponse {
  id: string;
  tenantId: string;
  sourceTaskId: string;
  targetTaskId: string;
  relationType: RelationType;
  createdBy: string | null;
  createdAt: string;
  /** In lists: the task at the other end, so a link can be shown without fetching it. */
  otherTask?: {
    id: string;
    number: number;
    title: string;
    status: string;
    projectId: string;
    projectKey: string;
  };
}
