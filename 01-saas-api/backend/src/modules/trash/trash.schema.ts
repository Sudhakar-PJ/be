import { z } from "zod";
import { PROJECT_KEY_REGEX } from "../projects/project.schema";

export const restoreTrashSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid trash item ID"),
  }),
  // A project only: restore it under a new key when another project took its old one.
  body: z
    .object({
      key: z
        .string()
        .trim()
        .toUpperCase()
        .regex(
          PROJECT_KEY_REGEX,
          "Project key must be 2-10 uppercase alphanumeric characters (e.g. 'API', 'CORE1')",
        )
        .optional(),
    })
    .optional(),
});

/** GET /trash: newest deletion first, in pages. */
export const listTrashSchema = z.object({
  query: z.object({
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(100),
  }),
});

export type ListTrashQuery = z.infer<typeof listTrashSchema>["query"];
