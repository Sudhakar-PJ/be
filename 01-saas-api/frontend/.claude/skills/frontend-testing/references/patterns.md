# Test patterns

## Render helper

```tsx
export function renderWithProviders(
  ui: React.ReactElement,
  { route = "/w/t-1/projects", user = buildUser(), signedIn = true } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  if (signedIn) setToken(makeJwt({ expInSeconds: 900, sub: user.id }), { broadcast: false });
  const router = createTestRouter(ui, { initialEntries: [route] });   // memory history
  const result = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...result, queryClient, router, user: userEvent.setup() };
}
```

Reset the session module between tests (`afterEach(() => resetSessionForTests())`): it is
module state and would otherwise leak a token into the next test.

## Per-test handler overrides

Default handlers return a plausible happy path. A test that needs a different answer overrides
just that route:

```ts
server.use(http.get("*/api/v1/projects", () => problem(403, "INSUFFICIENT_PERMISSIONS")));
```

`server.resetHandlers()` in `afterEach` removes the override.

Record what the app sent when the request itself is the assertion:

```ts
const seen: Request[] = [];
server.use(http.post("*/api/v1/tasks", async ({ request }) => {
  seen.push(request.clone());
  return HttpResponse.json({ status: "success", data: buildTask() }, { status: 201 });
}));
// …
expect(await seen[0].json()).toMatchObject({ title: "Write tests" });
expect(seen[0].headers.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
```

## The four states of a data screen

```ts
it("shows the empty state with a create action", async () => {
  server.use(http.get("*/api/v1/projects", () =>
    HttpResponse.json({ status: "success", data: { items: [], pageInfo: { hasNextPage: false } } })));
  const { findByRole } = renderWithProviders(<ProjectsPage />);
  expect(await findByRole("button", { name: /create project/i })).toBeVisible();
});

it("shows the error with the correlation id and retries", async () => {
  server.use(http.get("*/api/v1/projects", () => problem(500, "INTERNAL_ERROR")));
  const { findByText, user, getByRole } = renderWithProviders(<ProjectsPage />);
  expect(await findByText(/0190c7e0/)).toBeVisible();
  server.resetHandlers();
  await user.click(getByRole("button", { name: /try again/i }));
  expect(await findByText(buildProject().name)).toBeVisible();
});
```

(Check the generated schema for the real `pageInfo` field names before copying.)

## Infinite queries

Return page 1 with a cursor, page 2 without; click "Load more" (or scroll the sentinel with an
`IntersectionObserver` mock) and assert both pages' rows render and the second request carried
`?cursor=`.

## Optimistic updates

```ts
server.use(http.patch("*/api/v1/tasks/:id", async () => {
  await delay(50);
  return problem(500, "INTERNAL_ERROR");
}));
await user.click(getByRole("button", { name: /mark done/i }));
expect(getByRole("checkbox", { name: /done/i })).toBeChecked();      // optimistic
await waitFor(() => expect(getByRole("checkbox", { name: /done/i })).not.toBeChecked()); // rolled back
```

## Forms with server validation

```ts
server.use(http.post("*/api/v1/projects", () =>
  problem(422, "VALIDATION_ERROR", { errors: [{ field: "body.key", message: "Key must be 2-10 letters" }] })));
await user.type(getByLabelText(/key/i), "x");
await user.click(getByRole("button", { name: /create project/i }));
expect(await findByText("Key must be 2-10 letters")).toBeVisible();
expect(getByLabelText(/key/i)).toHaveAttribute("aria-invalid", "true");
expect(getByLabelText(/key/i)).toHaveFocus();
```

## Fake timers with userEvent

```ts
vi.useFakeTimers({ shouldAdvanceTime: true });
const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
await user.type(getByRole("searchbox"), "bug");
await vi.advanceTimersByTimeAsync(300);   // debounce
```

Restore with `vi.useRealTimers()` in `afterEach`.

## Things jsdom lacks

Install in `setup.ts` only what tests need: `navigator.locks` and `BroadcastChannel` fakes
(see `session-tests.md`), `IntersectionObserver`, `ResizeObserver` (Radix uses it),
`matchMedia`, `Element.prototype.scrollIntoView`, and `hasPointerCapture` /
`releasePointerCapture` (Radix Select). Keep each fake minimal.

## Flaky test checklist

- Shared `QueryClient` or session state between tests.
- An unawaited `user.*` call.
- `getBy*` used for something that appears asynchronously (use `findBy*`).
- Real timers racing a debounce or refresh timer.
- A handler that wasn't reset (`onUnhandledRequest: "error"` catches the opposite case).
