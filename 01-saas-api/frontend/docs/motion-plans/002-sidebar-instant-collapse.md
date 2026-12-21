# 002: Make the sidebar collapse instant

- **Status**: DONE (2026-12-21, awaiting PJ review)
- **Commit**: bafe361
- **Severity**: HIGH
- **Category**: Purpose and frequency (keyboard shortcut); Performance (layout properties); Easing (linear)
- **Estimated scope**: 1 file, 7 class strings

## Problem

The app sidebar (`src/components/app-shell/app-sidebar.tsx:27`, `collapsible="icon"`)
collapses and expands by animating layout properties over 200ms with a linear curve, in
`src/components/ui/sidebar.tsx`:

- `:218` sidebar gap (reserves the sidebar's space in the page): `transition-[width] duration-200 ease-linear`
- `:230` sidebar container: `transition-[left,right,width] duration-200 ease-linear`
- `:289` `SidebarRail`: `transition-all ease-linear`
- `:402` group label: `transition-[margin,opacity] duration-200 ease-linear`
- `:422` group action: `transition-transform` (nothing on it transforms)
- `:467` menu button (`sidebarMenuButtonVariants`): `transition-[width,height,padding]`
- `:554` menu action: `transition-transform` (nothing on it transforms)

Why it matters:

1. **Keyboard shortcut.** Ctrl/⌘+B toggles the sidebar (`sidebar.tsx:30`, handler at
   `:97`). `animate` step 1: keyboard-initiated actions get no animation.
2. **Layout every frame.** `width`, `left`, `right`, `margin`, `padding` are layout
   properties. As the gap's width animates, the whole page beside it (task table, board)
   re-lays out 12 times in 200ms. `animate` step 4 and the "Never ship" list.
3. **Linear curve** on UI motion; the skill keeps `linear` for constant motion only.

A width change can't be moved to `transform` without overlaying the content, so the fix
preference (standards.md, "Fix preference" 1) is to delete.

## Target

The sidebar snaps between 16rem and 3rem; label, buttons and rail change instantly. No
`transition-*`, `duration-*` or `ease-linear` remain on these seven elements. Hover colours
on menu buttons were never transitioned (their list didn't include colours), so hover feel
doesn't change.

The mobile sidebar renders as a `Sheet` (off-canvas); its motion is plan 005, not this one.

## Conventions to follow

Instant state changes for keyboard-reachable layout toggles are the rule in `animate`
step 1. The app's own nav tab links will also be instant after plan 003.

## Steps

All in `src/components/ui/sidebar.tsx`:

1. `:218`: remove `transition-[width] duration-200 ease-linear` →
   `"relative w-(--sidebar-width) bg-transparent"` (rest of the `cn(...)` unchanged).
2. `:230`: remove `transition-[left,right,width] duration-200 ease-linear`.
3. `:289`: remove `transition-all ease-linear`.
4. `:402`: remove `transition-[margin,opacity] duration-200 ease-linear`.
5. `:422`: remove `transition-transform`.
6. `:467`: remove `transition-[width,height,padding]`.
7. `:554`: remove `transition-transform`.

## Boundaries

- Only `sidebar.tsx`. Don't change `SIDEBAR_KEYBOARD_SHORTCUT`, widths, or the collapsed
  layout classes (`group-data-[collapsible=icon]:…`).
- Motion classes only. No new dependencies.
- If any quoted class string has changed since `bafe361`, stop and report.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint`, `npx vitest run` pass;
  `grep -n "transition" src/components/ui/sidebar.tsx` returns nothing.
- **Feel check**: click the sidebar trigger, then press Ctrl+B: the sidebar and the page
  beside it switch in one frame, with no squeezed text mid-way. On a project's task table,
  collapse and expand: no visible reflow animation. DevTools Performance: one layout per
  toggle, not a run of them.
- **Done when**: collapse/expand is instant by click, rail click and shortcut.
