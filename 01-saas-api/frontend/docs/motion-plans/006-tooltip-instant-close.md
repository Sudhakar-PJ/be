# 006: Close tooltips as fast as they open

- **Status**: DONE (2026-12-21, awaiting PJ review)
- **Commit**: bafe361
- **Severity**: LOW
- **Category**: Easing and duration; Asymmetry
- **Estimated scope**: 1 file, one class string

## Problem

> **Correction after applying (2026-12-21):** the claim below that tooltips "appear with no
> animation" is wrong. Measured in Chromium, Radix runs even a 0ms delay through its open
> timer, so the first tooltip is `delayed-open` and animates in; only neighbours opened in the
> skip window are `instant-open`. The fix still stands: the enter is now 125ms on the
> `ease-out` token, and the close has no animation, so it is never slower than the open.

`src/components/ui/tooltip.tsx:6` defaults `delayDuration` to 0, and the app shell's
`<TooltipProvider>` (`src/components/app-shell/app-shell.tsx:31`) doesn't override it. With
no delay, Radix marks an open tooltip `data-state="instant-open"`. The content classes at
`tooltip.tsx:42` animate only `data-[state=delayed-open]` and `data-open`
(`data-state="open"`, which a tooltip never has), so tooltips **appear with no animation**.

On close, though, `data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95`
plays a 150ms fade and shrink with no curve class (tw-animate-css falls back to plain
`ease`). The close is slower than the open, the reverse of standards 4 and 9 ("exits no
slower than entrances"), and uses a built-in curve.

These tooltips show on the collapsed sidebar's icons (`app-sidebar.tsx:40, 58, 78`), so
sweeping the pointer down the rail leaves a trail of fading tooltips.

## Target

- Close: instant (no exit animation), matching the instant open.
- For a tooltip that is ever given a delay, the enter follows the `animate` recipe
  ("Tooltip" in `references/recipes.md`): 125ms, `ease-out` token.

Resulting class string (only the motion classes change):

```
"z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background duration-125 ease-out has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
```

Keep `origin-(--radix-tooltip-content-transform-origin)`.

## Conventions to follow

`ease-out` resolves to the token `cubic-bezier(0.23, 1, 0.32, 1)` (`src/index.css:12`);
dialogs and menus already use it (`src/components/ui/dropdown-menu.tsx:43`).

## Steps

1. `src/components/ui/tooltip.tsx:42`: delete
   `data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95`, and add
   `duration-125 ease-out`.

## Boundaries

- Don't change `delayDuration` (shadcn's default 0 stays; changing hover timing is a
  behaviour decision, not motion).
- Only `tooltip.tsx`. No new dependencies.
- If the class string has changed since `bafe361`, stop and report.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint`, `npx vitest run` pass.
- **Feel check**: collapse the sidebar, sweep the pointer down the icons: each tooltip
  appears and disappears in one frame, no fading trail. DevTools Animations records
  nothing on close.
- **Done when**: no `data-closed:` animation classes in `tooltip.tsx`.
