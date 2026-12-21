import { z } from "zod";

import { paginationQueryFields } from "../../lib/pagination";

// Project Key regex: uppercase alphanumeric (e.g. "PRJ", "CORE2")
export const PROJECT_KEY_REGEX = /^[A-Z0-9]{2,10}$/;

export const createProjectSchema = z.object({
  body: z.object({
    name: z
      .string({ required_error: "Project name is required" })
      .trim()
      .min(2, "Project name must be at least 2 characters")
      .max(150, "Project name cannot exceed 150 characters"),
    key: z
      .string({ required_error: "Project key is required" })
      .trim()
      .toUpperCase()
      .regex(
        PROJECT_KEY_REGEX,
        "Project key must be 2-10 uppercase alphanumeric characters (e.g. 'API', 'CORE1')",
      ),
    description: z
      .string()
      .trim()
      .max(1000, "Description cannot exceed 1000 characters")
      .optional(),
    visibility: z.enum(["WORKSPACE", "PRIVATE"]).default("WORKSPACE"),
    leadId: z.string().uuid("Invalid lead ID").optional(),
  }),
});

export const updateProjectSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid project ID. Must be a valid UUID."),
  }),
  body: z
    .object({
      name: z
        .string()
        .trim()
        .min(2, "Project name must be at least 2 characters")
        .max(150, "Project name cannot exceed 150 characters")
        .optional(),
      description: z
        .string()
        .trim()
        .max(1000, "Description cannot exceed 1000 characters")
        .optional(),
      leadId: z.string().uuid("Invalid lead ID").nullable().optional(),
      visibility: z.enum(["WORKSPACE", "PRIVATE"]).optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field (name or description) must be provided for update",
    }),
});

/** GET /projects: newest first, optionally one status and a name or key search. */
export const listProjectsSchema = z.object({
  query: z.object({
    ...paginationQueryFields,
    status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
    q: z.string().trim().min(1).max(100).optional(),
  }),
});

export type ListProjectsQuery = z.infer<typeof listProjectsSchema>["query"];

export interface ProjectListOptions {
  cursor?: string | undefined;
  limit?: number | undefined;
  status?: "ACTIVE" | "ARCHIVED" | undefined;
  q?: string | undefined;
}

export const projectIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid project ID. Must be a valid UUID."),
  }),
});

export const addProjectMemberSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid project ID"),
  }),
  body: z.object({
    userId: z.string().uuid("Invalid user ID"),
    role: z.enum(["LEAD", "CONTRIBUTOR", "VIEWER"]).default("CONTRIBUTOR"),
  }),
});

export const projectMemberParamsSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid project ID"),
    userId: z.string().uuid("Invalid user ID"),
  }),
});

export type ProjectVisibility = "WORKSPACE" | "PRIVATE";
export type ProjectStatus = "ACTIVE" | "ARCHIVED";
export type ProjectMemberRole = "LEAD" | "CONTRIBUTOR" | "VIEWER";

export interface ProjectResponse {
  id: string;
  tenantId: string;
  name: string;
  key: string;
  description: string | null;
  leadId: string | null;
  status: ProjectStatus;
  visibility: ProjectVisibility;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type CreateProjectInput = z.infer<typeof createProjectSchema>["body"];
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>["body"];

export interface ProjectResponse {
  id: string;
  tenantId: string;
  name: string;
  key: string;
  description: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
