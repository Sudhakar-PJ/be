import { z } from "zod";

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const createTenantSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(100),
    slug: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(SLUG_REGEX, "Slug must be lowercase alphanumeric with hyphens"),
    avatarUrl: z.string().trim().url().max(500).optional(),
  }),
});

export const updateTenantSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
  }),
  body: z.object({
    name: z.string().trim().min(2).max(100).optional(),
    slug: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(SLUG_REGEX, "Slug must be lowercase alphanumeric with hyphens")
      .optional(),
    avatarUrl: z.string().trim().url().max(500).nullable().optional(),
  }),
});

// A bare domain name: labels of letters, digits and hyphens, at least one dot.
const DOMAIN_REGEX = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** PATCH /tenants/:id/security (owners). Any subset; the result must not lock out the caller. */
export const updateSecurityPolicySchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
  }),
  body: z
    .object({
      enforce2fa: z.boolean().optional(),
      ssoRequired: z.boolean().optional(),
      allowedSsoDomains: z
        .array(
          z.string().trim().toLowerCase().regex(DOMAIN_REGEX, "Enter a domain like example.com"),
        )
        .max(50)
        .transform((list) => [...new Set(list)])
        .optional(),
      membersCanCreateTokens: z.boolean().optional(),
    })
    .strict()
    .refine((body) => Object.keys(body).length > 0, "Send at least one policy to change"),
});

export const tenantIdParamsSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
  }),
});

export const createInvitationSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
  }),
  body: z.object({
    email: z.string().trim().email("Invalid invitee email").max(255),
    role: z.enum(["ADMIN", "MEMBER", "VIEWER"]).default("MEMBER"),
  }),
});

export const revokeInvitationParamsSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
    inviteId: z.string().uuid("Invalid invitation ID"),
  }),
});

export const updateMemberRoleSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
    userId: z.string().uuid("Invalid user ID"),
  }),
  body: z.object({
    role: z.enum(["OWNER", "ADMIN", "MEMBER", "VIEWER"]),
  }),
});

export const memberParamsSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
    userId: z.string().uuid("Invalid user ID"),
  }),
});

export const transferOwnershipSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
  }),
  body: z.object({
    newOwnerId: z.string().uuid("Invalid target user ID"),
  }),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>["body"];
export type UpdateTenantInput = z.infer<typeof updateTenantSchema>["body"];
export type UpdateSecurityPolicyInput = z.infer<typeof updateSecurityPolicySchema>["body"];
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>["body"];
