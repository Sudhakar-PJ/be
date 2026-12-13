import { test as base } from "@playwright/test";

/** `npm run e2e:stack`: the disposable local stack, with a mail catcher. */
export const LOCAL_STACK = process.env.E2E_STACK === "local";

/**
 * A made-up client IP for `key`. The backend trusts one proxy hop and rate-limits credential
 * requests at 20 a minute per IP. Every journey comes from this machine, so on the local stack
 * each test (and each setup account) presents its own IP, as separate users would. The Vite
 * proxy adds no X-Forwarded-For of its own, so the backend reads this one.
 */
export function clientIp(key: string): string {
  let h = 2166136261;
  for (const c of `${key}:${String(process.pid)}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return `10.${String((h >>> 16) & 255)}.${String((h >>> 8) & 255)}.${String(h & 255)}`;
}

/** Local stack only: never sent to the dev backend, whose rate limits stay as they are. */
export function clientIpHeader(key: string): Record<string, string> {
  return LOCAL_STACK ? { "X-Forwarded-For": clientIp(key) } : {};
}

/** Use this `test` in every spec: on the local stack each test gets its own client IP. */
export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, provide, testInfo) => {
    await provide({
      ...extraHTTPHeaders,
      ...clientIpHeader(`${testInfo.testId}:${String(testInfo.retry)}`),
    });
  },
});

export { expect } from "@playwright/test";
