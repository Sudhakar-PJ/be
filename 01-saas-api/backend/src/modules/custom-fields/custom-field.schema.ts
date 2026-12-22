import { z } from "zod";

export const CUSTOM_FIELD_TYPES = ["TEXT", "NUMBER", "DROPDOWN", "DATE", "MULTI_SELECT"] as const;

export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

/**
 * A dropdown's choices. Two options that differ only in case or surrounding spaces read as
 * the same choice, so they count as duplicates.
 */
const optionList = z
  .array(z.string().trim().min(1).max(100))
  .min(1)
  .max(100)
  .refine(
    (list) => new Set(list.map((o) => o.toLowerCase())).size === list.length,
    "Options must be unique",
  );

export const createCustomFieldSchema = z.object({
  body: z
    .object({
      projectId: z.string().uuid("Invalid project ID").optional(),
      name: z.string().trim().min(1, "Field name is required").max(50),
      fieldKey: z
        .string()
        .trim()
        .min(1, "Field key is required")
        .max(50)
        .regex(
          /^[a-z][a-z0-9_]*$/,
          "fieldKey must start with a lowercase letter and contain only lowercase letters, numbers, and underscores",
        ),
      fieldType: z.enum(CUSTOM_FIELD_TYPES),
      options: optionList.optional(),
      isRequired: z.boolean().default(false),
    })
    .superRefine((data, ctx) => {
      const needsOptions = data.fieldType === "DROPDOWN" || data.fieldType === "MULTI_SELECT";
      if (needsOptions && (!data.options || data.options.length === 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: `options array is required for ${data.fieldType} fields`,
        });
      }
      if (!needsOptions && data.options !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: `options is only allowed for DROPDOWN and MULTI_SELECT fields`,
        });
      }
    }),
});

export const listCustomFieldsQuerySchema = z.object({
  query: z.object({
    projectId: z.string().uuid("Invalid project ID").optional(),
  }),
});

export const customFieldIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid custom field ID"),
  }),
});

/**
 * The key, type and scope stay as created: stored task values depend on them. Options can be
 * added and reordered; removing one that tasks still use is refused.
 */
export const updateCustomFieldSchema = z.object({
  params: customFieldIdParamSchema.shape.params,
  body: z
    .object({
      name: z.string().trim().min(1, "Field name is required").max(50).optional(),
      options: optionList.optional(),
      isRequired: z.boolean().optional(),
    })
    .strict()
    .refine((body) => Object.keys(body).length > 0, "Send at least one field to change"),
});

export type CreateCustomFieldInput = z.infer<typeof createCustomFieldSchema>["body"];
export type UpdateCustomFieldInput = z.infer<typeof updateCustomFieldSchema>["body"];

export interface CustomFieldDefinitionResponse {
  id: string;
  tenantId: string;
  projectId: string | null;
  name: string;
  fieldKey: string;
  fieldType: CustomFieldType;
  options: string[] | null;
  isRequired: boolean;
  createdAt: string;
}
