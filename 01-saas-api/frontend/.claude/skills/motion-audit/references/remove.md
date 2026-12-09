# Remove mode

Put every existing animation on trial, then delete or reduce the ones that can't defend themselves. The burden of proof is reversed: "it's already there" and "it looks nice" are not defences. Deleting everything is also wrong: motion that bridges a jarring change (a toast that would teleport in, a sheet that shows where it came from) earns its place.

## Ground rules

1. **Only subtract.** Every edit deletes an animation, reduces it, or removes code it orphaned. Badly built animations that should stay are listed for `review`/`audit` and left untouched.
2. **Check removal hazards before deleting** (below). A removal that leaves an element invisible or breaks unmount timing is a regression.
3. **Ask before removing a dependency** (e.g. `motion`): propose it in the report.
4. **Respect documented decisions.**

## The gate

Walk every animation through this tree and record the deciding branch.

```
Triggered by the keyboard (shortcut, command palette, focus jump, arrow keys)?
└── Yes → DELETE.

Seen 100+ times a day (tab/sidebar switches, in-app route changes, list rows, board cards)?
└── Yes → DELETE.

On functional data the user reads or acts on (tables, counts, charts)?
└── Yes → DELETE, unless it shows a real change in value on a user action.

Can you name its purpose (feedback, spatial consistency, state indication, preventing a jarring change)?
├── No → Rare first-time moment (onboarding, empty state, success)?
│        ├── Yes → KEEP.
│        └── No → DELETE.
└── Yes → Seen tens of times a day (hover, frequent toggles, list expansion)?
          ├── Yes → REDUCE.
          └── No → Over budget (the `animate` duration table), or a slide/scale where a fade carries the same meaning?
                   ├── Yes → REDUCE.
                   └── No → KEEP.
```

## Reducing

Reduce means a smaller version of the same motion, never a different animation:

| Today | Reduced to |
| --- | --- |
| Hover with scale, lift or shadow growth | Colour/opacity only, ≤150ms, existing curve |
| Slide or scale entrance on a frequent surface | Opacity only, 150ms, existing curve |
| UI animation over 300ms (outside the mobile drawer and toasts) | 200–250ms, same curve |
| Stagger over 80ms per item, or over 300ms total | 30ms per item, or drop the stagger and fade the group as one |
| Infinite loop (pulse, shimmer, glow) on a persistent element | Run once, or keep the static end state |

If reducing would leave motion too small to carry its purpose, delete it.

## Where to hunt

- **Keyboard and high-frequency:** shortcut-opened dialogs with enter/exit animation; animated tab/segmented/sidebar indicators; in-app route transitions; hover transforms on rows and cards.
- **Decoration:** fade-in-on-scroll (`whileInView`, IntersectionObserver reveal classes); hover scale on non-primary cards; infinite loops on badges or borders; staggered entrances on lists loaded many times a day.
- **Functional data:** charts redrawing from zero on mount or refresh; numbers counting up on load; table rows animating in when data loads.
- **Over-engineering:** spinners or skeleton shimmer on operations under ~300ms; `transition-all`.

## Removal hazards

Check each before deleting:

- **Hidden start states.** `forwards` fill from `opacity: 0`, Motion `initial={{ opacity: 0 }}`, `starting:` classes, reveal classes waiting for an observer. Remove the start state with the animation, or the element stays invisible.
- **Code waiting for the animation.** `onAnimationEnd`, `transitionend`, `onExitComplete`, `setTimeout` sized to a duration. Delete the wait too.
- **Exit animations delaying unmount.** `AnimatePresence` holds a component until its exit ends; once the exit is gone it unmounts at once, so move whatever ran in `onExitComplete` to the close action.
- **Radix overlays.** Removing a `data-[state=closed]:animate-out` class makes the overlay vanish instantly, which is correct; removing only the enter keeps an orphan exit. Remove both together, or replace with `animate-none`.
- **Layout animations hiding a jump.** If removing `layout` reveals a layout shift, keep the animation and report the shift; fixing layout is out of scope.
- **Focus timed after motion.** Focus moved in an animation callback moves immediately once the animation is gone.
- **Tests and selectors** waiting on animation classes or durations change with it.

## Cleanup

Delete what the removals orphaned: unreferenced `@keyframes` and `animate-*` utilities; `motion.div` → `div` where no motion props remain; empty `AnimatePresence` wrappers and unused variants; unused Motion imports; easing/duration tokens with zero references. If `motion` is no longer imported anywhere, propose dropping the dependency.

## Workflow

1. **Recon** (shared step in `../SKILL.md`).
2. **Sweep** every hunt class. Done when each yielded `file:line` candidates or was cleared.
3. **Gate** every candidate; record the branch.
4. **Hazards:** for each Delete and Reduce, list the hazards that applied, or "none".
5. **Edit:** apply deletions, reductions and cleanup.
6. **Verify:** typecheck and tests; grep every removed keyframe, class and variant name to confirm nothing references it.
7. **Report.**

## Report

**Part 1: removed and reduced**, ordered by how often the user hits it:

| # | Location | Was | Verdict | Deciding branch |
| --- | --- | --- | --- | --- |

**Part 2: kept** (required): up to 5 animations considered and kept, each with the purpose that saved it; plus any that stay but are badly built, for `review`/`audit`.

**Part 3: cleanup and verdict:** orphaned code removed, any dependency proposed for removal, one paragraph on how over-animated it was, and what needs a human check on a real device.
