# 003: Stop the route tabs' underline from cross-fading

- **Status**: DONE (2026-12-21, awaiting PJ review)
- **Commit**: bafe361
- **Severity**: MEDIUM
- **Category**: Purpose and frequency (animated tab indicator)
- **Estimated scope**: 3 files, one class token each

## Problem

The tab strips on the project page, account page and workspace settings use a link class
with `transition-colors` (Tailwind's default 150ms):

- `src/routes/_app/w/$workspaceId/projects/$projectId.tsx:53`
- `src/routes/_app/account.tsx:14`
- `src/routes/_app/w/$workspaceId/settings.tsx:22`

All three read:

```
"-mb-px inline-flex h-9 ... border-b-2 border-transparent px-1 text-sm text-muted-foreground transition-colors hover:text-foreground ... data-[status=active]:border-primary data-[status=active]:font-medium data-[status=active]:text-foreground"
```

`transition-colors` includes `border-color`, so on every tab switch the old tab's underline
fades out while the new one fades in. Tab switches are 100+/day, in-app route changes, and
reachable by keyboard; "Animated tab, segmented-control or sidebar indicator" is on the
`animate` skill's "Never ship" list (instant state change instead).

## Target

The underline and active text colour switch instantly. Remove `transition-colors`
entirely; the hover text colour then changes instantly too, which is fine (`animate`:
tens/day hover is "colour only, ≤150ms, **or nothing**").

## Conventions to follow

Same pattern as plan 002: instant state changes on navigation. The strings are duplicated
across the three files; keep them identical after the edit.

## Steps

1. `src/routes/_app/w/$workspaceId/projects/$projectId.tsx:53`: delete ` transition-colors`.
2. `src/routes/_app/account.tsx:14`: delete ` transition-colors`.
3. `src/routes/_app/w/$workspaceId/settings.tsx:22`: delete ` transition-colors`.

## Boundaries

- Motion only; don't merge the three duplicated strings into a shared constant (separate
  refactor, not motion).
- No new dependencies.
- If any of the three strings no longer contains `transition-colors`, stop and report.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint`, `npx vitest run` pass.
- **Feel check**: on a project, click between Tasks / Board / About, and Tab + Enter
  through them: the underline jumps to the new tab in one frame. Same on Account and
  Settings.
- **Done when**: `grep -n "transition" ` on the three files finds nothing in the tab link
  strings.
