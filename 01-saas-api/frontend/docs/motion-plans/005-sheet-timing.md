# 005: Bring the side sheet and its backdrop to the sheet timing

- **Status**: DONE (2026-12-21, awaiting PJ review)
- **Commit**: bafe361
- **Severity**: LOW
- **Category**: Easing and duration; Cohesion and tokens
- **Estimated scope**: 1 file, 2 class strings

## Problem

`src/components/ui/sheet.tsx` (used by the task sheet, the webhook deliveries sheet and
the mobile sidebar):

- `:38` backdrop: `"fixed inset-0 z-50 bg-overlay duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"`
  runs 100ms with no curve class, so tw-animate-css falls back to plain `ease`.
- `:63` panel: `"fixed z-50 flex flex-col gap-4 ... shadow-lg transition duration-200 ease-sheet ... data-open:animate-in data-open:fade-in-0 data-[side=right]:data-open:slide-in-from-right-10 ... data-closed:animate-out data-closed:fade-out-0 data-[side=right]:data-closed:slide-out-to-right-10 ..."`
  runs 200ms both ways.

Against the `animate` skill (duration table, "Side sheet" recipe in
`references/recipes.md`):

1. The sheet should open in **250ms** and close in **200ms** with `ease-sheet`
   (exit faster than enter; standards 4 and 9). It is 200/200.
2. The recipe says "Overlay on the same timings" so backdrop and panel read as one surface.
   The backdrop is 100ms on a different curve.
3. `transition` (Tailwind's broad property list) has nothing to transition: the motion
   comes from the `animate-in`/`animate-out` keyframes, which Radix waits on before
   unmounting.

## Target

Panel and backdrop share: open 250ms, close 200ms, curve `--ease-sheet`
(`cubic-bezier(0.165, 0.84, 0.44, 1)`, `src/index.css:15`):

```
ease-sheet data-open:duration-250 data-closed:duration-200
```

tw-animate-css reads `--tw-duration` and `--tw-ease`, which these utilities set. The slide
distance (`slide-in-from-right-10`, 2.5rem) and the fade stay. Reduced motion: the global
rule (`src/index.css:213`) already makes both instant.

## Conventions to follow

Curve tokens are in `src/index.css:11-16`; `ease-sheet` is already used on the panel
(`sheet.tsx:63`). Recipe: `.claude/skills/animate/references/recipes.md`, "Side sheet".

## Steps

1. `src/components/ui/sheet.tsx:38`: replace `duration-100` with
   `ease-sheet data-open:duration-250 data-closed:duration-200`.
2. `src/components/ui/sheet.tsx:63`: replace `transition duration-200 ease-sheet` with
   `ease-sheet data-open:duration-250 data-closed:duration-200`.

## Boundaries

- Only `sheet.tsx`; don't change slide distances, sides, widths, or the consumers'
  `SheetContent` classes.
- No new dependencies.
- If the quoted strings have changed since `bafe361`, stop and report.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint`, `npx vitest run` pass (sheet tests
  use Testing Library, which doesn't wait on animations).
- **Feel check**: open a task from the table, close it with Esc. In DevTools Animations at
  10%: `enter` on panel and backdrop both 250ms, `exit` both 200ms, same curve. Backdrop and
  panel arrive together. Narrow the window and open the mobile sidebar: same timings, from
  the left. Toggle `prefers-reduced-motion`: both appear instantly.
- **Done when**: panel and backdrop show matching 250/200ms `cubic-bezier(0.165, 0.84,
  0.44, 1)` animations, and `sheet.tsx` has no bare `transition`.
