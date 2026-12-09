# E2E fixtures: per-worker auth, seeding, TOTP

Shapes to adapt, not code to paste. Check the generated API types for exact request and
response fields.

## Worker-scoped account and login

```ts
// e2e/fixtures.ts
import { test as base, expect, request, type BrowserContext } from "@playwright/test";
import { createAccount, createWorkspace, deleteWorkspace, freshToken } from "./support/api";

type Worker = {
  account: { email: string; password: string; userId: string };
  authFile: string;            // this worker's storageState, under e2e/.auth/
  workspaceId: string;
};

export const test = base.extend<{}, { worker: Worker }>({
  worker: [async ({}, use, workerInfo) => {
    const run = process.env.E2E_RUN_ID ?? Date.now().toString(36);
    const email = `e2e-w${workerInfo.workerIndex}-${run}@example.test`;
    const password = `E2e!${run}${workerInfo.workerIndex}-long-enough`;

    const api = await request.newContext({ baseURL: "http://localhost:3000" });  // via the Vite proxy
    const account = await createAccount(api, { email, password });     // signup (+ verify via test helper)
    const res = await api.post("/api/v1/auth/login", { data: { email, password } });
    expect(res.ok()).toBeTruthy();
    const { data } = await res.json();
    const workspaceId = await createWorkspace(api, data.accessToken, `E2E w${workerInfo.workerIndex}`);

    const authFile = `e2e/.auth/worker-${workerInfo.workerIndex}.json`;
    await api.storageState({ path: authFile });   // holds the rotated refresh cookie only

    await use({ account: { email, password, userId: account.id }, authFile, workspaceId });

    await deleteWorkspace(api, await freshToken(api, { email, password }), workspaceId); // new API login
    await api.dispose();
  }, { scope: "worker" }],

  context: async ({ browser, worker }, use) => {
    const context = await browser.newContext({ storageState: worker.authFile });
    await use(context);
    // Persist the rotated cookie for the next test in this worker; the old one is now spent.
    await context.storageState({ path: worker.authFile });
    await context.close();
  },

  page: async ({ context, worker }, use) => {
    const page = await context.newPage();
    await page.goto(`/w/${worker.workspaceId}`);
    await expect(page.getByRole("navigation", { name: /main/i })).toBeVisible();
    await use(page);
  },
});
export { expect };
```

Why the `context` fixture writes `storageState` back: every page load refreshes, which rotates
the cookie, so the file from the previous test is spent. One worker runs one test at a time,
so the hand-over is sequential. Tests that open a **second tab** must use `context.newPage()`
in the same context (shared cookie jar), which is exactly the two-tab case the app's Web Lock
handles.

Tests that start signed out (sign-up, login, reset) use `browser.newContext()` without
storage state, and their own fresh account.

## Seeding helpers

```ts
// e2e/support/api.ts — direct API calls with the worker's access token
export async function createProject(api: APIRequestContext, token: string, workspaceId: string, body: { name: string; key: string }) {
  const res = await api.post("/api/v1/projects", {
    data: body,
    headers: { Authorization: `Bearer ${token}`, "X-Tenant-ID": workspaceId, "Idempotency-Key": crypto.randomUUID() },
  });
  if (!res.ok()) throw new Error(`createProject ${res.status()}: ${await res.text()}`);
  return (await res.json()).data;
}
```

- Keep the worker's access token from the API login for seeding. It expires after 15 min;
  when a worker needs a fresh one (long runs, teardown), **log in again through the API** to
  get a separate session. Never call `/api/v1/auth/refresh` from the API context: its cookie
  is the same one the browser contexts rotate, so that would be a replay
  (`TOKEN_REUSE_DETECTED`).
- Unique names: `` `Proj ${workerIndex}-${run}` ``; project keys must be unique per workspace.
- Email verification and reset tokens: add a test-only path in `support/api.ts` that reads
  them from the local backend (e.g. from the dev database or a dev mail sink). Confirm with the user
  which one the backend exposes before writing it; don't add test-only endpoints to the backend
  without approval.

## TOTP

```ts
// e2e/support/totp.ts — RFC 6238, SHA-1, 6 digits, 30 s period: matches backend lib/totp.ts,
// which accepts ±1 step
import { createHmac } from "node:crypto";

export function totp(base32Secret: string, now = Date.now()): string {
  const key = base32Decode(base32Secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  const code = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, "0");
}
```

- Read the secret from the setup response in the test (it is shown once in the UI; read it
  from the dialog or the intercepted response), enable MFA, sign out, sign in, enter
  `totp(secret)`.
- If a code is rejected right at a 30 s boundary, generate the next window's code; don't add
  sleeps.
- Wrong-code tests: 5 wrong codes lock the MFA token (`MFA_TOKEN_LOCKED`), 10 in 15 min lock the
  user (`MFA_LOCKED`). Use a dedicated account for lock tests so they can't affect others.

## CI notes

- Start the backend stack (Postgres, Redis, API with migrations) before `npx playwright test`.
- `npx playwright install --with-deps chromium` in CI; locally once after install.
- Upload `playwright-report/` and traces as artifacts on failure.
- `e2e/.auth/` is gitignored and never uploaded as an artifact.
