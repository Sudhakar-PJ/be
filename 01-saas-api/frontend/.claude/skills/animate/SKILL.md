---
name: animate
description: Build motion in this app's React + shadcn/Radix UI, deciding in order whether it animates at all, its purpose, tool, properties, curve and duration, interruption and exit, and reduced motion. Use when adding or changing any animation or transition, hover or press feedback, popover/dropdown/tooltip/dialog/sheet/toast motion, accordions, staggered groups, multi-step view swaps, drag, swipe or board drag-and-drop, or when motion feels slow, janky, jumpy or off. Covers Emil Kowalski's design-engineering motion rules for this app.
---

# Animate

The one motion skill for this app: a dense B2B product (task tables, a board, dialogs, settings) whose personality is **crisp**. Motion here confirms, orients and bridges; it never performs. Write each animation so it passes `motion-audit review` the first time.

Two failure modes, the first worse:

1. **Animating something that shouldn't animate.** Step 1 exists to produce zero lines of code sometimes. That is a success.
2. **The right thing with the wrong ingredients**: `ease-in` on an entrance, `scale(0)`, keyframes on a toast, a sluggish dropdown.

Make the call, state the reasoning in one line, write the code. Never offer motion options as a menu.

## Ground rules

1. **Run the sequence in order.** Steps 1 and 2 gate everything.
2. **Every value comes from the tokens and tables here**, or from tokens already in the app's CSS. Need a curve that isn't here? Add it as a named token, sourced from [easing.dev](https://easing.dev/) or [easings.co](https://easings.co/).
3. **Extend the app's tokens; one system only.**
4. **Reduced motion and hover gating ship with the animation.**
5. **Cheapest tool that works.**

## Tokens

One block, in the app's CSS file inside `@theme` (Tailwind v4 turns each `--ease-*` into an `ease-*` utility; `--ease-out` and `--ease-in-out` replace Tailwind's weak defaults):

```css
@theme {
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);       /* enter/exit: strong ease-out */
  --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);   /* on-screen movement */
  --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);    /* full-width edge drawer (Vaul / iOS sheet) */
  --ease-sheet: cubic-bezier(0.165, 0.84, 0.44, 1); /* side sheets and small floating drawers */
}
```

In Motion, pass the same curves as arrays (`ease: [0.23, 1, 0.32, 1]`).

## The build sequence

### 1. Should this animate at all?

| Frequency | Examples in this app | Decision |
| --- | --- | --- |
| 100+ times/day, or keyboard-initiated | command palette, shortcuts, focus jumps, arrow-key navigation, tab/segmented/sidebar switches, route changes inside the app | **No animation.** Stop here. |
| Tens of times/day | row hover, list navigation, frequent toggles, checkbox ticks | Near-imperceptible: colour/opacity only, ≤150ms, or nothing |
| Occasional | dropdowns, popovers, dialogs, sheets, toasts, accordions | Standard animation |
| Rare / first-time | onboarding, empty states, success moments | The delight budget lives here |

Keyboard-initiated is a disqualifier, not a judgment call. When the request fails this gate, say so and offer the non-motion alternative (instant state change, a static affordance).

### 2. Name the purpose

One of: **feedback**, **spatial consistency**, **state indication**, **preventing a jarring change**, **delight** (rare tier only). Can't name it: don't build it.

Data the user is reading or acting on (tables, counts, charts) moves only to show a real change in value on a user action. Re-animating on mount or refresh is decoration. Rows never stagger in when data loads.

### 3. Pick the tool, cheapest first

| Need | Tool |
| --- | --- |
| Hover, press, colour, a class/attribute toggle | **CSS transition** (Tailwind `transition-*` utilities) |
| Radix overlay enter/exit (dropdown, popover, tooltip, select, dialog, sheet) | **The tw-animate-css classes shadcn generated** (`data-[state=open]:animate-in …`). Radix waits for a CSS *animation* to finish before unmounting, so overlays use these keyframe classes. See [recipes](references/recipes.md). |
| Entry on mount for a non-Radix element | **`@starting-style`** (Tailwind `starting:` variant) |
| Predetermined motion that must stay smooth while the page is busy | **CSS animation** on `transform`/`opacity` |
| Programmatic control, no library | **WAAPI** (`element.animate()`) |
| Springs, exit animations of plain React elements, layout animation, gesture-driven values | **Motion** (`motion/react`) |
| Board reordering | **dnd-kit**, with the rules in [gestures](references/gestures.md) |

GSAP is not used in this app.

Needs a *component* (toast, dialog, sheet, drawer, dropdown, command menu)? Use the shadcn component (`shadcn` skill); toasts are Sonner (`ask-sonner` skill). Desktop side panels are shadcn **Sheet**; a mobile bottom drawer is shadcn **Drawer** (Vaul). Never hand-roll these.

### 4. Pick the properties

- **`transform` and `opacity`.** `clip-path` is the sanctioned third; `height` only for accordions (measured, via `--radix-accordion-content-height`). Name properties explicitly: `transition-[transform,opacity]`, `transition-colors`, never `transition-all`.
- **Start from `scale(0.95–0.97)` + `opacity: 0`.** Nothing appears from `scale(0)`.
- **Origin at the trigger** for dropdowns, popovers, tooltips, selects: keep the `origin-(--radix-…-transform-origin)` class shadcn adds. **Dialogs are exempt**; they stay centered.
- **Percentages in `translate()`** move by the element's own size; prefer them to pixels.
- **Motion's `x`/`y`/`scale`/`rotate`** are hardware-accelerated on HTML elements in recent Motion versions (14.x). If they still drop frames while the page is busy, animate the full string: `animate={{ transform: "translateX(100px)" }}`.
- **Set `transform` on the moving element itself**, never through a CSS variable on a parent: that recalculates styles for every child.

### 5. Curve and duration, or a spring

| Situation | Easing |
| --- | --- |
| Entering or exiting | `ease-out` (the token) |
| Moving or morphing on screen | `ease-in-out` (the token) |
| Hover / colour change | `ease` |
| Constant motion (progress, marquee) | `linear` |

`ease-out` at 200ms *feels* faster than any slow-start curve at the same duration, because movement begins at once. Built-in `ease-out` is too weak for a deliberate animation; use the token.

| Element | Duration |
| --- | --- |
| Press feedback | 100–160ms |
| Row/item hover (colour only) | ≤150ms |
| Tooltip, small popover | 125–200ms |
| Dropdown, select, popover menu | 150–250ms |
| Dialog | ≤250ms (shadcn's 200ms default is in budget) |
| Side sheet | open 250ms / close 200ms, `ease-sheet` |
| Mobile bottom drawer (Vaul, full width, edge-attached) | Vaul default: 500ms `ease-drawer` |
| Accordion | 200ms |
| Toast | Sonner's defaults; don't retune |

UI motion stays under 300ms; the mobile drawer and toasts are the only exceptions. **Exit faster than enter** (e.g. 250 in / 200 out): the user has already decided.

**Springs** for drag release, interruptible gestures, and values that should carry velocity:

```js
{ type: "spring", bounce: 0, duration: 0.4 }    // default: critically damped, no overshoot
{ type: "spring", bounce: 0.2, duration: 0.4 }  // only when a drag/flick released it (0.1–0.2)
```

Bounce 0 is the default because a button or menu applies no force; a flick does. A spring that feels "weird" usually needs more damping (less bounce).

### 6. Interruption and exit

- **Transitions or springs for anything triggered rapidly or touched by a gesture** (toasts, toggles, expand/collapse, drags): they retarget from the current value; keyframes restart from zero. Radix overlays are the exception from step 3.
- **Exit the way it entered.** A sheet from the right leaves to the right; a toast leaves through the edge it came from.
- **Exits are simultaneous and simpler.** Nothing reverse-staggers out.
- **Asymmetric where the user decides:** slow on a deliberate phase, snappy on the system's response.
- **An element that leaves stops taking space at once**, so siblings close the gap while it fades (Motion `AnimatePresence mode="popLayout"`). See [choreography](references/choreography.md).

### 7. Reduced motion and pointer gating

Reduced motion means **gentler, not zero**: keep opacity and colour changes that aid comprehension, drop movement and scale. Groups appear together; drag tracking stays, momentum and bounce go.

```tsx
// Tailwind: drop movement, keep the fade
className="motion-safe:data-[state=open]:zoom-in-95 data-[state=open]:fade-in-0"

// Motion
const reduce = useReducedMotion();
const closedX = reduce ? 0 : "-100%";
```

Hover: Tailwind v4's `hover:` already applies only under `(hover: hover)`, which is enough for the colour/opacity hovers this app uses. Product UI has no hover transforms (no scale, no lift on rows or cards). Touch users get press feedback through `active:`.

## References

- [references/recipes.md](references/recipes.md): load whenever the request is a press state, dropdown/popover/select, tooltip, dialog, sheet, drawer, toast, accordion, inline entry, crossfade, or WAAPI. Start from the recipe.
- [references/choreography.md](references/choreography.md): load when two or more elements move on the same event (stagger, view swap, multi-step flow, item removal).
- [references/gestures.md](references/gestures.md): load for drag, swipe, sheets with snap points, rubber-banding, or board drag-and-drop.
- [references/performance.md](references/performance.md): load when motion drops frames, stutters, degrades as content grows, or you are reaching for `will-change`.
- [references/ui-polish.md](references/ui-polish.md): small non-motion details that make UI feel finished (tabular numbers, pluralisation, dates, avatars).

## Never ship

Self-check before finishing. Each is a block in `motion-audit review`.

| Never | Instead |
| --- | --- |
| `transition-all` / `transition: all` | Name the properties |
| `scale(0)` entrance | `scale(0.95)` + `opacity: 0` |
| A slow-start (`ease-in`) curve on UI | `ease-out` token |
| Built-in `ease-out` on a deliberate animation | `--ease-out` token |
| Animation on a keyboard or 100+/day action | No animation |
| Animated tab, segmented-control or sidebar indicator | Instant state change |
| Rows or list items staggering in on data load | Render together |
| Hover scale, lift or shadow growth in the app | Colour/opacity, ≤150ms |
| UI duration over 300ms (outside drawer/toast) | 150–250ms |
| `transform-origin: center` on a trigger-anchored overlay | Radix transform-origin variable (dialogs exempt) |
| Keyframes on toasts, toggles or anything a gesture touches | Transitions or springs |
| Animating `width`/`height`/`margin`/`padding`/`top`/`left` | `transform` / `opacity` (measured accordion height excepted) |
| Spring bounce on something a button opened | `bounce: 0` |
| Missing reduced-motion handling | Gentler variant, not zero |
| `will-change` added up front | Only after a visible shift or measured jank |

## Output

Write the code. Then, in a few lines:

- **Gate result**: frequency tier and purpose. If something was rejected, which and why.
- **Ingredients**: tool, properties, curve, duration or spring config.
- **Feel check**: what can't be judged from code (a crossfade, a spring, opacity against height in a changing list), and how to check it: play at 2–5× duration or 10% in the DevTools Animations panel, step frame by frame, try gestures on a real phone, look again the next day.
