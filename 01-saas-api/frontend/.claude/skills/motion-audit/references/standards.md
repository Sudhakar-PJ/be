# Motion standards

What a review or audit measures. **Values** (tokens, durations, springs, recipes) live only in the `animate` skill (`../../animate/SKILL.md` and its `references/`); cite them from there so the two skills can never disagree.

## The ten standards

A violation of any is a finding.

1. **Justified motion.** It answers "why does this animate?" with feedback, spatial consistency, state indication, or preventing a jarring change (delight only at the rare tier). "It looks cool" on a frequent surface is a block.
2. **Frequency-appropriate.** Keyboard-initiated and 100+/day actions have no animation: command palette, shortcuts, tab/segmented/sidebar switches, in-app route changes. Tens/day is colour/opacity only. Occasional gets standard motion; rare gets delight.
3. **Responsive easing.** Enter/exit uses the `ease-out` token; on-screen movement the `ease-in-out` token. A slow-start (`ease-in`) curve on UI is a block. Built-in `ease-out` on a deliberate animation is a finding. Sonner toasts keep their own `ease`.
4. **In budget.** Durations match the table in `animate` (UI under 300ms; only the mobile drawer and toasts exceed it). Exits are no slower than entrances.
5. **Origin and physicality.** Trigger-anchored overlays keep the Radix `transform-origin` class; dialogs stay centered. Entrances start from `scale(0.95–0.97)` + opacity, never `scale(0)`.
6. **Interruptibility.** Toasts, toggles, expand/collapse and anything a gesture touches use transitions or springs. Radix overlay enter/exit keyframes (tw-animate-css) are the documented exception.
7. **Compositor-friendly properties.** `transform` and `opacity`; `clip-path` and measured accordion height are the exceptions. Layout properties, `transition-all`, and child transforms driven through a parent CSS variable are findings.
8. **Accessibility.** Reduced motion is honoured as gentler, not zero (opacity/colour kept, movement dropped). No hover transforms in product UI; any hover motion elsewhere is pointer-gated.
9. **Asymmetric where the user decides.** Deliberate phases slower, system responses snappy; exits shorter than entrances.
10. **Cohesion.** Crisp and consistent with the rest of the app: no bounce on anything a button opened (`bounce: 0`), one timing family per component, curves from the shared tokens. When unsure whether motion feels right, the strongest move is often to delete it.

## Flag on sight

- `transition-all` / `transition: all`
- `scale(0)` entrances
- A slow-start curve on any UI interaction
- Animation on a keyboard shortcut, command palette, or 100+/day action
- An animated tab, segmented-control or sidebar indicator
- Rows, list items or board cards staggering in on data load
- Hover scale, lift or shadow growth on rows, cards or list items
- UI duration over 300ms with no documented exception
- `transform-origin: center` (or a missing origin class) on a dropdown, popover, tooltip or select
- Keyframes on toasts, toggles, or anything a gesture touches
- Animated layout properties (except measured accordion height)
- A CSS variable on a parent driving child transforms
- Spring bounce on something opened by a button
- Missing reduced-motion handling on movement
- `will-change` with no recorded problem
- GSAP anywhere in the product UI

## Fix preference

Propose earlier moves before later ones:

1. **Delete** (high-frequency, keyboard-triggered, no purpose).
2. **Reduce** (shorter, smaller, fewer properties).
3. **Fix the easing** (token curves).
4. **Fix origin or physicality.**
5. **Make it interruptible** (transitions or springs).
6. **Move it to the compositor** (`transform`/`opacity`, full transform string, WAAPI).
7. **Asymmetric timing.**
8. **Polish** (blur-masked crossfade, `@starting-style` entry, choreography fixes).
9. **Accessibility and cohesion.**

## Verdict rules (review mode)

- **Block:** any feel-breaking regression; animation on a keyboard or 100+/day action; `scale(0)` or a slow-start curve on UI; a layout-property animation with an easy compositor fix.
- **Approve:** none of the above; nothing that should obviously be deleted; durations and easing within the `animate` tables; interruptibility handled where needed; reduced motion respected.

## Audit categories

Audit mode checks these eight; each finding carries `file:line` and evidence.

1. **Purpose and frequency.** Motion on keyboard or high-frequency surfaces; decoration on functional data.
2. **Easing and duration.** Slow-start curves, built-in curves on deliberate motion, out-of-budget durations, tooltips that delay and animate every time instead of opening instantly after the first.
3. **Physicality and origin.** `scale(0)`, missing Radix origin classes, pressable elements without press feedback.
4. **Interruptibility.** Keyframes on rapidly triggered or gesture-touched UI; drags without velocity-aware release; hard stops at drag edges.
5. **Performance.** Layout properties, `transition-all`, parent-variable-driven transforms, Motion shorthands or layout animations running during route changes or fetches, rAF loops doing what CSS could, blur over 20px.
6. **Accessibility.** Movement without reduced-motion handling, reduced-motion handling that removes all feedback, hover transforms.
7. **Cohesion and tokens.** Hand-typed curves that duplicate the tokens, a bouncy component in a crisp app, sub-animations of one component on different timing families.
8. **Missed opportunities.** Teleporting state changes, overlays with no spatial link to their trigger, rare moments rendered flat. At most 4, grounded in observed seams.

Severity: **HIGH** = feel-breaking (slow-start curve, animation on keyboard/high-frequency actions, dropped frames, `scale(0)`). **MEDIUM** = noticeably off (wrong origin, non-interruptible dynamic UI, missing reduced motion). **LOW** = polish (token consolidation, crossfade masking).
