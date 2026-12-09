# Find mode

Sweep the interface for moments that would genuinely benefit from motion, and propose an exact recipe for each. This mode is a filter as much as a finder: a short list of high-conviction suggestions beats a wishlist, and an interface that is already right is a good result.

## The gate

Every candidate survives all four, in order. Record each answer; it goes in the report.

1. **Frequency.** Use step 1 of `animate`. Keyboard-initiated or 100+/day: reject. Tens/day: reject, or colour/opacity only.
2. **Purpose.** Name it: feedback, spatial consistency, state indication, preventing a jarring change, or delight (rare tier only). Can't name it: reject.
3. **Speed.** It must work inside the duration table in `animate`. If it only works slow and showy, reject.
4. **Function.** Data the user reads or acts on doesn't move for style.

## Where to hunt

- **Feedback gaps:** pressable elements with no `active:` state; optimistic updates with no visible acknowledgement.
- **Teleporting state:** content that appears, swaps or vanishes instantly where a short entry would prevent a jarring change (inline errors, a newly created item, banners); collapsibles that snap open.
- **Missing spatial story:** overlays without the Radix origin class; side panels with no direction.
- **Group entrances:** occasional or first-run groups (onboarding, empty states) that pop in at once. Never data-loaded rows.
- **Gesture seams:** draggable elements that snap with no physics, drags with distance-only dismissal, hard stops at edges.
- **Rare moments:** first-run, empty states, success. The only places delight is welcome.

Sweeps: conditional renders with no transition (`{isOpen &&`), clickable elements with no `active:` class, collapsible markup, drag handlers, empty-state and success components.

## Workflow

1. **Recon** (shared step in `../SKILL.md`).
2. **Sweep** every hunt class above. Done when each class yielded candidates with `file:line` evidence or was explicitly cleared.
3. **Gate** every candidate.
4. **Report.**

## Report

**Part 1: opportunities**, ordered by leverage, at most 5–7 for the whole app:

| # | Location | Today | Purpose | Frequency | Suggested motion |
| --- | --- | --- | --- | --- | --- |

Every "Suggested motion" cell carries exact values from `animate` (token curve, duration, properties, reduced-motion variant), or names the `animate` recipe to use.

**Part 2: rejected candidates** (required): up to 5 places considered and not suggested, each with the gate question that killed it. This section is what separates the mode from a wishlist.

**Part 3: verdict:** one short paragraph on how much motion the interface needs, and the single highest-leverage suggestion. Any row can become a plan with `/motion-audit audit plan <suggestion>`.
