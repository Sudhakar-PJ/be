# Recipes

Starting points for this app's common cases, written for shadcn (Radix base), Tailwind v4 and the tw-animate-css classes shadcn generates. Curves are the tokens in `../SKILL.md`. Start from the recipe, then adapt.

Most overlays need **no new code**: shadcn already generated their motion. The job is to keep that motion inside budget and correct, not to rebuild it.

---

## How shadcn overlay motion works

Generated overlay content carries classes like:

```tsx
"data-[state=open]:animate-in data-[state=closed]:animate-out
 data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0
 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95
 data-[side=bottom]:slide-in-from-top-2
 origin-(--radix-dropdown-menu-content-transform-origin)"
```

- `animate-in` / `animate-out` are tw-animate-css keyframes. Radix keeps the element mounted until the exit *animation* ends, which is why overlays use keyframes rather than transitions.
- Tune timing with `duration-*` and `ease-*` utilities on the same element (tw-animate-css reads them). The first time you change them, confirm the effect in the DevTools Animations panel.
- Keep the `origin-(--radix-…-transform-origin)` class. Radix sets the variable to the trigger's side, so the panel grows out of what was clicked. Variables per primitive: `--radix-dropdown-menu-content-transform-origin`, `--radix-popover-content-transform-origin`, `--radix-tooltip-content-transform-origin`, `--radix-select-content-transform-origin`, `--radix-context-menu-content-transform-origin`, `--radix-hover-card-content-transform-origin`, `--radix-menubar-content-transform-origin`.
- Reduced motion: prefix the movement classes with `motion-safe:` (`motion-safe:data-[state=open]:zoom-in-95`) and leave the fades unprefixed.

---

## Press feedback

Any pressable element. Instant confirmation that the interface heard the user.

```tsx
"transition-transform duration-160 ease-out active:scale-[0.97]"
```

`scale()` scales the label and icon too, which is what reads as a physical press. Range 0.95–0.98; 0.97 is the default. `:active` works for touch and mouse alike, so it needs no hover gating.

## Row and item hover

Tens of times a day: colour only.

```tsx
"transition-colors duration-150 hover:bg-muted/50"
```

No scale, lift, or shadow growth on rows, list items or board cards.

## Dropdown, popover, select, context menu

shadcn's defaults (fade + `zoom-95`, a 2-unit slide from the trigger side, tw-animate-css's default duration) sit inside the 150–250ms budget. Leave them, and check:

- the `origin-(--radix-…)` class is present;
- the enter curve is the `ease-out` token: add `ease-out` to the content's classes if the computed timing function shows plain `ease`;
- if you lengthen it, stay ≤250ms in and shorter out (`data-[state=open]:duration-200 data-[state=closed]:duration-150`).

## Tooltip

Faster than a popover, plus the detail most implementations miss: once one tooltip is open, neighbours open instantly with no animation.

Radix marks this on the content: `data-state="delayed-open"` for the first tooltip, `data-state="instant-open"` for neighbours opened while the skip window is active.

```tsx
"data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0
 data-[state=delayed-open]:zoom-in-97 duration-125 ease-out
 data-[state=instant-open]:animate-none
 origin-(--radix-tooltip-content-transform-origin)"
```

Keep the delay on the first tooltip (`TooltipProvider delayDuration`); it prevents accidental activation. Use shadcn's default delay unless there's a reason.

## Dialog

The one overlay that stays centered (`transform-origin: center` is correct here). shadcn's Dialog (fade + `zoom-in-95`, 200ms) is within the ≤250ms budget; keep it, with the overlay's fade on the same duration so backdrop and panel read as one surface. Exit can be shorter (`data-[state=closed]:duration-150`).

Command palette dialogs opened by a shortcut get **no** animation: `animate-none` on content and overlay.

## Side sheet

shadcn Sheet ships a slow default (open 500 / close 300). Bring it into budget:

```tsx
"data-[state=open]:duration-250 data-[state=closed]:duration-200 ease-sheet"
```

Overlay on the same timings. A sheet from the right leaves to the right.

## Mobile bottom drawer

shadcn Drawer is Vaul. Keep Vaul's defaults: 500ms `--ease-drawer` (`cubic-bezier(0.32, 0.72, 0, 1)`). The curve is steep at the start, so 500ms still feels snappy and lands softly. This timing is right only for a full-width, edge-attached sheet; a small floating drawer overrides to 200ms:

```css
[data-vaul-drawer]  { transition: transform 0.2s var(--ease-sheet); }
[data-vaul-overlay] { transition: opacity 0.2s var(--ease-sheet); }
```

Put `data-vaul-no-drag` on interactive children so pressing a button inside doesn't start a drag. Drag rules: [gestures](gestures.md).

## Toast

Sonner, configured through `ask-sonner`. Keep its motion defaults: they're tuned (transitions, not keyframes; `ease`, slightly slower than typical UI) so stacked toasts retarget instead of jumping. Toasts enter and leave through the same edge, and swipe-dismiss runs along that axis.

## Accordion / collapsible

shadcn's accordion animates measured height (`--radix-accordion-content-height`) with `animate-accordion-down/up`. This is the one sanctioned height animation. Keep it at 200ms `ease-out`; longer is both sluggish and expensive, since it lays out every frame.

## Inline entry without Radix (banner, inline error, new row the user just created)

```tsx
"transition-[opacity,transform] duration-200 ease-out
 starting:opacity-0 starting:translate-y-1"
```

The `starting:` variant is `@starting-style`: the element animates from those values on first render, with no JS. If it ever needs to exit, use Motion's `AnimatePresence`, or skip the exit.

## Masking a crossfade that won't settle

When two states visibly double-expose during a swap and easing/duration tuning doesn't fix it, blur the seam:

```css
.content { transition: filter 200ms ease, opacity 200ms ease; }
.content.transitioning { filter: blur(2px); opacity: 0.7; }
```

Blur blends two objects into one perceived change. Keep animated blur under 20px (2–5px is enough); it is expensive, especially in Safari.

## Programmatic, without a library

WAAPI gives JS control with CSS-grade performance:

```js
element.animate(
  [{ opacity: 0, transform: "scale(0.97)" }, { opacity: 1, transform: "scale(1)" }],
  { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "both" }
);
```

Hardware-accelerated, interruptible, no bundle cost.

## Destructive actions

No motion recipe: deleting a task uses an undo toast; deleting a project or workspace, or anything irreversible, uses a type-to-confirm dialog. Hold-to-confirm is not used in this app.
