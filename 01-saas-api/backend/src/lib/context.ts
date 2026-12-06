import { AsyncLocalStorage } from "node:async_hooks";
import { TenantRole } from "../types/express";

export interface RequestContext {
  correlationId: string;
  userId?: string | undefined;
  tenantId?: string | undefined;
  tenantRole?: TenantRole | undefined;
  /** How the request authenticated (set by authenticate()). */
  authType?: "JWT" | "PAT" | undefined;
  /** Client IP as resolved by Express (honours `trust proxy`). */
  ipAddress?: string | undefined;
  userAgent?: string | undefined;
}

export const asyncLocalStorage = new AsyncLocalStorage<RequestContext>();

export function getRequestContext(): RequestContext | undefined {
  return asyncLocalStorage.getStore();
}

export function getCorrelationId(): string | undefined {
  return asyncLocalStorage.getStore()?.correlationId;
}
