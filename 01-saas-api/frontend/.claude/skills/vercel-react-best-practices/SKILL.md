---
name: vercel-react-best-practices
description: React performance rules from Vercel Engineering, scoped to this Vite SPA. Use when writing, reviewing or refactoring React components, hooks, data fetching, code splitting, bundle size, re-renders or list rendering in the frontend.
license: MIT
metadata:
  author: vercel
  version: "1.0.0"
  scope: Vite SPA (React + TanStack Router + TanStack Query); Next.js and server rules removed
---

# Vercel React Best Practices (Vite SPA)

Performance rules for this app, ordered by impact. The source guide covers Next.js too; everything that needs a server (server components, server actions, SSR hydration, API routes) is removed, and Next.js APIs are rewritten for Vite and TanStack.

## This app

- **Server data:** TanStack Query (`client-query-dedup`). Never `useEffect` + `useState` for fetched data.
- **URL state** (filters, sort, tab, pagination, selected item): TanStack Router typed search params (`validateSearch`, `useSearch`, `navigate({ search })`). Not `useState`, not a separate URL-state library.
- **Code splitting:** lazy routes (`*.lazy.tsx` or `autoCodeSplitting`) and `React.lazy` (`bundle-dynamic-imports`). Router preloading with `defaultPreload: 'intent'` (`bundle-preload`).
- **Web storage** (`client-localstorage-schema`, `js-cache-storage`) holds UI preferences only. Tokens and secrets never go in localStorage or sessionStorage (see `owasp-security`).
- **Ties go to readability.** These rules win when there's a measurable cost; they don't justify wrappers or memoization nobody needs (see `ponytail`).

## Rule categories by priority

| Priority | Category | Impact | Prefix |
|----------|----------|--------|--------|
| 1 | Eliminating waterfalls | CRITICAL | `async-` |
| 2 | Bundle size | CRITICAL | `bundle-` |
| 3 | Client-side data fetching | MEDIUM-HIGH | `client-` |
| 4 | Re-render optimization | MEDIUM | `rerender-` |
| 5 | Rendering performance | MEDIUM | `rendering-` |
| 6 | JavaScript performance | LOW-MEDIUM | `js-` |
| 7 | Advanced patterns | LOW | `advanced-` |

## Quick reference

### 1. Eliminating waterfalls (CRITICAL)

- `async-cheap-condition-before-await`: check cheap sync conditions before awaiting flags or remote values
- `async-defer-await`: move `await` into the branch that uses it
- `async-parallel`: `Promise.all()` for independent operations
- `async-dependencies`: start each operation as soon as its own inputs are ready

### 2. Bundle size (CRITICAL)

- `bundle-dynamic-imports`: `React.lazy` / lazy routes for heavy components and routes
- `bundle-barrel-imports`: no barrel files in app code
- `bundle-analyzable-paths`: literal import paths, explicit `import()` maps, `import.meta.glob`
- `bundle-defer-third-party`: load analytics and error tracking after first render
- `bundle-conditional`: load modules only when the feature is turned on
- `bundle-preload`: preload on hover/focus; router intent preloading

### 3. Client-side data fetching (MEDIUM-HIGH)

- `client-query-dedup`: TanStack Query for server data, shared `queryOptions`, tenant-first keys
- `client-event-listeners`: one global listener shared by many subscribers
- `client-passive-event-listeners`: passive listeners for scroll and touch
- `client-localstorage-schema`: version and minimize stored data

### 4. Re-render optimization (MEDIUM)

- `rerender-defer-reads`: don't subscribe to state only used in callbacks
- `rerender-memo`: move expensive work into memoized components
- `rerender-memo-with-default-value`: hoist default non-primitive props
- `rerender-dependencies`: primitive dependencies in effects
- `rerender-derived-state`: subscribe to derived booleans, not raw values
- `rerender-derived-state-no-effect`: derive state during render, not in effects
- `rerender-functional-setstate`: functional `setState` for stable callbacks
- `rerender-lazy-state-init`: pass a function to `useState` for expensive initial values
- `rerender-simple-expression-in-memo`: no `useMemo` for cheap primitives
- `rerender-split-combined-hooks`: split hooks with independent dependencies
- `rerender-move-effect-to-event`: interaction logic in event handlers
- `rerender-transitions`: `startTransition` for non-urgent updates
- `rerender-use-deferred-value`: defer expensive renders so input stays responsive
- `rerender-use-ref-transient-values`: refs for values that change often but don't render
- `rerender-no-inline-components`: never define components inside components

### 5. Rendering performance (MEDIUM)

- `rendering-animate-svg-wrapper`: animate a wrapper `div`, not the SVG
- `rendering-content-visibility`: `content-visibility` for long lists
- `rendering-hoist-jsx`: static JSX outside components
- `rendering-svg-precision`: fewer decimals in SVG coordinates
- `rendering-activity`: `<Activity>` for show/hide that keeps state
- `rendering-conditional-render`: ternary, not `&&`, when the condition can be a number
- `rendering-usetransition-loading`: `useTransition` for pending state
- `rendering-resource-hints`: `preconnect`/`preload` in `index.html` or React DOM hint APIs
- `rendering-script-defer-async`: `defer`/`async` on script tags in `index.html`

### 6. JavaScript performance (LOW-MEDIUM)

- `js-batch-dom-css`: group style changes via classes or `cssText`
- `js-index-maps`: build a `Map` for repeated lookups
- `js-cache-property-access`: cache properties read in loops
- `js-cache-function-results`: module-level cache for pure function results
- `js-cache-storage`: cache localStorage/sessionStorage reads
- `js-combine-iterations`: one loop instead of chained `filter`/`map`
- `js-length-check-first`: compare lengths before expensive comparisons
- `js-early-exit`: return early
- `js-hoist-regexp`: create RegExps outside loops
- `js-min-max-loop`: loop for min/max instead of sorting
- `js-set-map-lookups`: `Set`/`Map` for O(1) lookups
- `js-tosorted-immutable`: `toSorted()` instead of copying and sorting
- `js-flatmap-filter`: `flatMap` to map and filter in one pass
- `js-request-idle-callback`: defer non-critical work to idle time

### 7. Advanced patterns (LOW)

- `advanced-effect-event-deps`: `useEffectEvent` results stay out of effect deps
- `advanced-event-handler-refs`: store event handlers in refs
- `advanced-init-once`: initialize once per app load
- `advanced-use-latest`: `useLatest` for stable callback refs

## How to use

Read the rule file before applying it: `rules/<rule-name>.md`. Each has the reason, an incorrect example and a correct one. `rules/_sections.md` describes the categories; `rules/_template.md` is the format for adding a rule.

When reviewing code, check it against every category from 1 down; report the rule name with each finding.
