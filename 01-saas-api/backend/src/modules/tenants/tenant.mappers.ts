import { type TenantRole } from "../../types/express";
import {
  type InvitationRecord,
  type TenantMemberDetailRecord,
  type TenantRecord,
  type TenantSummaryRecord,
  type TenantWithRoleRecord,
} from "./tenant.repository";

/*
 * Database rows to API responses (camelCase, like auth, users, projects and tasks).
 * Internal columns stay out: `deleted_at` (always null here, the queries filter it) and an
 * invitation's `token_hash` and `tenant_id`.
 */

export interface WorkspaceResponse {
  id: string;
  name: string;
  slug: string;
  avatarUrl: string | null;
  enforce2fa: boolean;
  ssoRequired: boolean;
  /** Email domains allowed when SSO is required; empty means any. */
  allowedSsoDomains: string[];
  /** Off: only admins and owners create access tokens. */
  membersCanCreateTokens: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export function toWorkspaceResponse(record: TenantRecord): WorkspaceResponse {
  return {
    id: record.id,
    name: record.name,
    slug: record.slug,
    avatarUrl: record.avatar_url,
    enforce2fa: record.enforce_2fa,
    ssoRequired: record.sso_required,
    allowedSsoDomains: record.allowed_sso_domains ?? [],
    membersCanCreateTokens: record.members_can_create_tokens,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

export function toWorkspaceWithRoleResponse(
  record: TenantWithRoleRecord,
): WorkspaceResponse & { role: TenantRole } {
  return { ...toWorkspaceResponse(record), role: record.role };
}

export function toWorkspaceSummaryResponse(
  record: TenantSummaryRecord,
): WorkspaceResponse & { memberCount: number; projectCount: number } {
  return {
    ...toWorkspaceResponse(record),
    memberCount: record.member_count,
    projectCount: record.project_count,
  };
}

export interface MemberResponse {
  userId: string;
  email: string;
  fullName: string;
  role: string;
  createdAt: Date;
}

/** Workspace and project member rows share these columns. */
export function toMemberResponse(
  record: Pick<TenantMemberDetailRecord, "user_id" | "email" | "full_name" | "created_at"> & {
    role: string;
  },
): MemberResponse {
  return {
    userId: record.user_id,
    email: record.email,
    fullName: record.full_name,
    role: record.role,
    createdAt: record.created_at,
  };
}

export interface InvitationResponse {
  id: string;
  email: string;
  role: InvitationRecord["role"];
  status: InvitationRecord["status"];
  invitedBy: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export function toInvitationResponse(record: InvitationRecord): InvitationResponse {
  return {
    id: record.id,
    email: record.email,
    role: record.role,
    status: record.status,
    invitedBy: record.invited_by,
    expiresAt: record.expires_at,
    createdAt: record.created_at,
  };
}
