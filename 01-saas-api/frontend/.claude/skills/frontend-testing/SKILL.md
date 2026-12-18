---
name: frontend-testing
description: Unit and component tests for the React SPA with Vitest, Testing Library and MSW. Use when writing or fixing tests for components, hooks, the API client or session manager, setting up MSW handlers or test utilities, deciding what to test in a module, or when a test is flaky. For browser end-to-end tests use `playwright-e2e`.
---

# Frontend testing (Vitest + Testing Library + MSW)

Tests exercise the app the way a user and the network do: render real components, mock only
the network (MSW), assert on what the user sees. The API contract being tested is the
`api-session` skill; read it before testing anything that sends requests.

## Setup (once, in the scaffold module)

```
vitest.config.ts       environment: "jsdom", setupFiles: ["src/test/setup.ts"]
src/test/
  setup.ts             jest-dom matchers, MSW server lifecycle, cleanup
  server.ts            setupServer(...handlers) from msw/node
  handlers/            default happy-path handlers, one file per API area
  fixtures/            typed builders: buildTask(), buildProject(), problem()
  render.tsx           renderWithProviders(): QueryClient + router + session + tenant
```

`setup.ts`:

```ts
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./server";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));  // unmocked call = failure (MSW 3; was onUnhandledRequest in v2)
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
```

Run type checks with `npx tsc -p tsconfig.app.json --noEmit` (a root `tsc --noEmit` in a Vite
project checks nothing).

## Rules

**1. Mock the network, not the modules.** Use MSW handlers for API behaviour. Don't
`vi.mock` the API client, TanStack Query or the router: the test then proves nothing about the
wiring. `vi.mock` is for true boundaries only (e.g. `navigator.clipboard`, timers via
`vi.useFakeTimers`).

**2. Handlers are typed from the OpenAPI schema.** Build response bodies with the generated
types (`paths[...]["responses"][200]["content"]["application/json"]`) or fixture builders
typed from them, so a backend change breaks the test build instead of passing silently. URLs
use the same base path as the app (`*/api/v1/tasks`).

**3. A fresh `QueryClient` per test**, with `retry: false` and `gcTime: Infinity`; never share
one between tests. `renderWithProviders` creates it, plus a memory-history router, the session
store with a signed-in user (or not), and the active `workspaceId` in the route.

**4. Query like a user.** `getByRole` (with `name`), `getByLabelText`, `getByText`; `getByTestId`
only when nothing semantic exists. Use `userEvent` (`userEvent.setup()`), not `fireEvent`.
Assert with `findBy*` / `waitFor` for async UI. A test that needs a CSS selector is pointing
at a missing label: fix the component.

**5. Problem details through fixtures.** Error paths use one helper so every error test
matches the real wire format:

```ts
export const problem = (status: number, code: string, extra: Partial<ApiProblemBody> = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code,
      correlationId: "0190c7e0-0000-7000-8000-000000000000", instance: "/test", ...extra },
    { status, headers: { "Content-Type": "application/problem+json", ...(extra.headers ?? {}) } },
  );
// validation: problem(422, "VALIDATION_ERROR", { errors: [{ field: "body.title", message: "Required" }] })
```

**5b. Media queries:** jsdom has a real `matchMedia` that answers for a 1024px-wide window,
so `max-width: 1279px` matches in tests. A test that needs a wide desktop (or a phone) stubs
`window.matchMedia` with `vi.spyOn` and restores it after. jsdom applies no Tailwind CSS: a
`hidden` class doesn't hide anything there, so use the `hidden` attribute (Tailwind's base
styles enforce it) for things that must also leave the accessibility tree.

**6. No snapshot tests of rendered markup.** They break on every styling change and catch
nothing. Assert specific text, roles, states and calls. (`toMatchAriaSnapshot` belongs to the
Playwright suite.)

**7. No sleeps.** Fake timers for debounce, refresh scheduling and `Retry-After`;
`await vi.advanceTimersByTimeAsync(ms)`. Use `userEvent.setup({ advanceTimers:
vi.advanceTimersByTime })` when both are involved.

## What to test per module

| Module type | Must have |
|---|---|
| API client / session | The behaviours in [references/session-tests.md](references/session-tests.md): single-flight refresh, cross-tab, forced sign-out, retry-once, `INVALID_CREDENTIALS` not swallowed, 429/503 policy, idempotency key reuse, If-Match conflict |
| Data screen (list, table, board) | All four states: loading, empty, error (problem card with correlation ID + retry), success; pagination "load more"; a permission-denied action |
| Form | Valid submit sends the right body; server `422 VALIDATION_ERROR` lands on the right fields; submit disabled only while pending; focus moves to the first error |
| Mutation with optimistic update | Optimistic change visible immediately; rolled back on error; reconciled on success |
| Auth screens | Each error code the screen branches on (see `api-session` `references/error-codes.md`) |
| Pure helpers (`safeReturnTo`, formatters) | Table-driven unit tests including the hostile inputs |

Leave one small test for any non-trivial logic (ponytail); skip tests for markup-only
components.

## Patterns

Detailed patterns, including the refresh-race test, live in
[references/session-tests.md](references/session-tests.md) and
[references/patterns.md](references/patterns.md) (render helper, per-test handler overrides,
infinite queries, optimistic updates, fake timers with userEvent, BroadcastChannel and
`navigator.locks` in jsdom).

dnd-kit in jsdom (`features/tasks/board.test.tsx`): jsdom lays nothing out, so fake
`Element.prototype.getBoundingClientRect` (columns side by side, cards stacked, the drag
overlay where the lifted card was). The keyboard sensor listens on the document: fire keys
at the focused element, not `window`, and wait a frame after pick-up before the arrows.
