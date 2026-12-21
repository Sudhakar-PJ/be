export type TenantRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";
export type TenantPlan = "FREE" | "PRO" | "ENTERPRISE";

export interface AuthenticatedUser {
  id: string;
  email: string;
}

export interface TenantContext {
  id: string;
  role: TenantRole;
  plan?: TenantPlan;
}

export interface AuthContext {
  type: "JWT" | "PAT";
  scopes: readonly string[];
  patId?: string;
  authMethod?: "password" | "oidc";
  /** JWT only: the session passed an MFA challenge at login. */
  mfaVerified?: boolean;
  /** JWT only: epoch ms of the user's last active authentication. */
  authTimeMs?: number;
  /** JWT only: the session family (`sid` claim) the token was minted for. */
  sessionFamilyId?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      tenant?: TenantContext;
      auth?: AuthContext;
    }
  }
}
