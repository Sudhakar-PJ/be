# 001: Name the button's transition properties so the focus ring snaps

- **Status**: DONE (2026-12-21, awaiting PJ review)
- **Commit**: bafe361
- **Severity**: HIGH
- **Category**: Purpose and frequency (keyboard-initiated motion); Performance (`transition-all`)
- **Estimated scope**: 1 file, one class token

## Problem

`src/components/ui/button.tsx:7`, the base class of `buttonVariants`:

```
"group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring active:not-aria-[haspopup]:translate-y-px ..."
```

`transition-all` animates every property that changes, including the focus ring
(`ring-3` is a `box-shadow`) and the focus border. Each Tab onto a button fades the ring in
over 150ms. Focus moves are keyboard-initiated, and the `animate` skill (step 1) says they
get no animation. `transition-all` is also on its "Never ship" list. The button is the most
used control in the app, so this is felt everywhere.

## Target

Only the properties that give hover and press feedback transition; the ring and focus
border change instantly:

```
transition-[color,background-color,border-color,opacity,translate]
```

- `color`, `background-color`: hover colours of every variant (≤150ms, `animate` step 5).
- `border-color`: outline variant hover. (The focus border also uses border-color; it is a
  colour-only change of ≤150ms, which is acceptable, but the ring itself no longer fades.)
- `opacity`: disabled and `data-pending` states.
- `translate`: the 1px press (`active:…:translate-y-px`; Tailwind v4 uses the `translate`
  property). Press feedback budget is 100–160ms; Tailwind's default 150ms fits.

Duration and curve stay Tailwind's defaults (150ms). Reduced motion is already handled by
the global rule in `src/index.css:213`.

## Conventions to follow

Tokens live in `src/index.css` `@theme` (lines 11–16). Exemplar of a control whose ring
does not animate: `src/components/ui/input.tsx:13` uses `transition-colors`, which leaves
out `box-shadow`.

## Steps

1. `src/components/ui/button.tsx:7`: replace `transition-all` with
   `transition-[color,background-color,border-color,opacity,translate]`. Change nothing else
   in the string.

## Boundaries

- Only `button.tsx`. Other `transition-all` uses are plans 004 and 007.
- Don't change the press style (`translate-y-px`) or any variant.
- No new dependencies.
- If line 7 no longer contains `transition-all`, stop and report.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint`, `npx vitest run` all pass (no test
  depends on transitions).
- **Feel check**: Tab through a toolbar of buttons: the ring appears at once, no fade. Hover
  a ghost button: background still eases in. Press and hold: the 1px press still moves.
  In DevTools Animations at 10%, a Tab focus records no box-shadow transition.
- **Done when**: no `transition-all` in `button.tsx`; focus ring appears instantly.
