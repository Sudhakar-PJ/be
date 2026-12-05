import { AsyncLocalStorage } from "node:async_hooks";
import { TenantRole } from "../types/express";

export interface RequestContext {
  correlationId: string;
  userId?: string | undefined;
  tenantId?: string | undefined;
  tenantRole?: TenantRole | undefined;
}

export const asyncLocalStorage = new AsyncLocalStorage<RequestContext>();

export function getRequestContext(): RequestContext | undefined {
  return asyncLocalStorage.getStore();
}

export function getCorrelationId(): string | undefined {
  return asyncLocalStorage.getStore()?.correlationId;
}
