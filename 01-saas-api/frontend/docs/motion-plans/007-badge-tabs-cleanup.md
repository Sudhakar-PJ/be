# 007: Remove unused transitions from Badge and Tabs

- **Status**: DONE (2026-12-21, awaiting PJ review)
- **Commit**: bafe361
- **Severity**: LOW
- **Category**: Performance (`transition-all`); Purpose and frequency (animated tab indicator)
- **Estimated scope**: 2 files, 3 class tokens

## Problem

1. `src/components/ui/badge.tsx:7`: the base class has `transition-all`. No badge in the
   app is interactive (none uses `asChild`, `href` or `onClick`; checked at `bafe361`), so
   nothing should animate. `transition-all` is on the `animate` "Never ship" list.
2. `src/components/ui/tabs.tsx:63` (`TabsTrigger`): `transition-all`, which also fades the
   focus ring (same problem as plan 001).
3. `src/components/ui/tabs.tsx:66` (`TabsTrigger`'s line indicator):
   `after:transition-opacity` fades the active underline in and out on each tab switch: an
   animated tab indicator ("Never ship").

`Tabs` is only used on the dev UI page today (`src/routes/dev/-ui/data.tsx`), but it's a
shared component, and the first product screen to use it would inherit both problems.

## Target

- `Badge`: no transition.
- `TabsTrigger`: hover text colour may ease (≤150ms), focus ring and active state are
  instant; the underline appears instantly.

## Conventions to follow

Exemplar for colour-only hover with an instant ring: `src/components/ui/input.tsx:13`
(`transition-colors`).

## Steps

1. `src/components/ui/badge.tsx:7`: delete ` transition-all`.
2. `src/components/ui/tabs.tsx:63`: replace `transition-all` with `transition-colors`.
3. `src/components/ui/tabs.tsx:66`: delete ` after:transition-opacity`.

## Boundaries

- Only these two files. Don't restyle the variants.
- No new dependencies.
- If the quoted classes are gone or changed since `bafe361`, stop and report.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint`, `npx vitest run` pass.
- **Feel check**: on `/dev/ui`, switch tabs with the mouse and with arrow keys: the active
  background and underline change in one frame; hover text colour still eases.
- **Done when**: `grep -n "transition-all" src/components/ui/` returns nothing (together with
  plans 001 and 004).
