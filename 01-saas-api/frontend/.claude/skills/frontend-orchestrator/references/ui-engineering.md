# UI engineering standards

How components are structured in this app (React + Vite SPA, TanStack Router and Query).

## Component size and composition

- A component file over ~200 lines is split into subcomponents by **composition** (children,
  slots, small presentational parts). Splitting is fine; adding wrappers, config objects or
  "for later" options is not (see `ponytail`).
- Colocate a feature's files:

  ```text
  features/tasks/board/
  ├── task-board.tsx          # composition
  ├── task-card.tsx           # presentational
  ├── task-card.test.tsx      # tests
  └── use-task-board.ts       # query/state hook
  ```

- Model mutually exclusive props as a discriminated union instead of many optional booleans:

  ```tsx
  type TaskBadgeProps =
    | { variant: "status"; status: TaskStatus }
    | { variant: "priority"; priority: TaskPriority };
  ```

- Never define a component inside another component's body.

## The four states

Every data-driven component renders all four; never `null` or a blank area:

1. **Loading:** a `Skeleton` that matches the final layout, so nothing shifts. Skip it for
   loads that finish in under ~300ms.
2. **Empty:** the shadcn `Empty` component with a call to action.
3. **Error:** an error boundary around async surfaces, showing the problem's `title`, a
   "Retry" action, and the `correlationId` with a copy button (see `api-session`).
4. **Success:** the populated, interactive view.

## Three layers of state

| State | Where it lives |
|---|---|
| Server data (`/api/v1/...`) | TanStack Query only. Never copied into `useState` or a global store. Query keys start with the tenant: `['tenants', tenantId, 'tasks', filters]`, so switching workspace can never show another workspace's cache. |
| View state a reload should keep (filters, search, sort, tab, cursor) | URL, through TanStack Router typed search params (`validateSearch`). Validate by hand, not with zod: route options ship in the first-load bundle. **Return every key, `undefined` when missing or invalid**: the router spreads the validated result over the raw URL params, so a key left out keeps its raw, unchecked value (`router-core` `router.js`, `{ ...parentSearch, ...strictSearch }`). Navigate with only the keys in use, so unknown params don't ride along. |
| Ephemeral UI (open/closed, draft text, hover) | `useState` in the component. A shared client store only for cross-component UI state that props can't reasonably carry. |

Derive values during render instead of syncing them in effects.

## Code splitting

Heavy, rarely used modules (charts, markdown editor, export tools) load on demand:

```tsx
const ActivityChart = lazy(() =>
  import("./activity-chart").then((m) => ({ default: m.ActivityChart })),
);

<Suspense fallback={<Skeleton className="h-64 w-full" />}>
  <ActivityChart />
</Suspense>
```

Route-level splitting uses TanStack Router's lazy routes. Keep hook dependency arrays
exhaustive (the lint rule enforces it).

## Accessibility baseline

- Semantic elements: `<button>`, `<a>`, `<nav>`, `<main>`, `<aside>`; Radix primitives for
  dialogs and menus. No click handlers on `div`s.
- Everything reachable and operable by keyboard (`Tab`, `Enter`, `Space`, `Escape`). Dialogs
  and sheets trap focus and return it to the trigger on close.
- Contrast 4.5:1 for text, 3:1 for large text and UI shapes.
- `aria-expanded`, `aria-haspopup` where Radix doesn't already set them; `aria-live="polite"`
  for async results and validation messages.

## Tokens only

All colours, borders, radii and shadows come from tokens or Tailwind's token-backed utilities
(`bg-card`, `border-border`, `rounded-md`). No inline hex, no raw palette classes.

## Building a screen

1. Read the target route, its nearest components, and the tokens. Facts in the project beat
   general taste.
2. Reuse installed components first; then the shadcn registry. A parallel lookalike of an
   existing component is a defect.
3. Keep the established density, radius, type, icon set and rhythm unless the user asks for a
   redesign.
4. Use real product copy and real states (from the API types), never lorem ipsum or fake
   brand names.
5. No decorative gradients, stacks of cards, glass effects or oversized headlines.
6. Never claim a component, token or capability exists without opening it.

## Reviewing a screen

Findings ordered by user impact, with file and line, grouped as: defects; design-system drift;
accessibility and interaction; responsive risks; subjective suggestions (labelled as such).
Check in this order:

- semantic controls and accessible names;
- keyboard access, visible focus, dialog and menu behaviour;
- target size, disabled and loading states;
- overflow and fixed-width assumptions at 320px and 200% zoom;
- reduced motion;
- hard-coded values that bypass tokens;
- duplicate primitives instead of existing components;
- inconsistent type, radius, spacing, shadow or icons;
- placeholder copy or missing empty/error states.

Fix only clear, deterministic defects without asking. Redesigns and behaviour changes go to
the user first.
