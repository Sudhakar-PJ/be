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
