# Animation performance

Making motion land every frame. The question here is never "does it look right?" but "does each frame finish in time?".

Two failure modes, the first worse:

1. **"It's smooth on my machine."** A fast laptop hides almost everything here. The bar is a mid-range phone, and on a 120Hz screen the frame budget is half what you think.
2. **Sprinkling `will-change` and calling it fixed.** It's the last step. Most jank is the wrong property or a busy main thread.

Name the cause before changing code, and say which findings are verified from code and which need a recording on a device.

## Symptom table

| Problem | Solution |
| --- | --- |
| Animation stutters | Animate `transform`/`opacity`, not `width`/`height`/`top`/`margin` |
| Shadow animation is choppy | `filter: drop-shadow()` (composited in Chrome; measure elsewhere) |
| Jank only during navigation or data loading | Move the animation to CSS or WAAPI so it runs off the main thread |
| Motion `x`/`y` drops frames on a busy page | Animate the full `transform` string |
| Hand-rolled animation drops frames in React | Write to `ref.current.style` or a motion value, not state |
| Drag gets laggier as the list grows | Stop animating an inherited CSS variable; set `transform` directly |
| Blur transition lags (especially Safari) | Keep animated `blur()` under 20px |
| Unexpected properties animate | Replace `transition-all` with explicit properties |
| Element shifts 1px when motion starts or ends | `will-change: transform`, only once you see it |
| Long list scrolls slowly | Virtualize: render only what's visible |

## The frame budget

60fps gives **16.7ms** per frame; a 120Hz screen gives **8ms**. Design against the smaller number. A layout recalculation on a complex page can take over 100ms: a dozen missed frames, not one.

## What you animate

| Tier | Properties | Cost |
| --- | --- | --- |
| Composite only | `transform`, `opacity` | Cheapest; promoted to their own layer |
| Paint + composite | `box-shadow`, `border-radius`, `color`, `background-color` | Redraw every frame |
| Layout + paint + composite | `width`, `height`, `padding`, `margin`, `top`, `left`, `border-width` | Most expensive; can move everything around it |

Swap down a tier:

| Instead of | Animate |
| --- | --- |
| `width`/`height`/`padding` to grow or shrink | `scale()` |
| `top`/`left`/`margin` to move | `translate()` (percentages are the element's own size) |
| `display`/`visibility` swaps | `opacity`, then `visibility: hidden` at the end |
| `box-shadow` | `filter: drop-shadow(…)` |

Layout properties also move the wrong things: animating a sidebar's `margin-left` re-lays-out the whole page beside it every frame; `translateX` doesn't. Colour transitions on hover are paint-tier but short and cheap enough at ≤150ms.

## Where it runs

| Driver | Thread |
| --- | --- |
| JS + `requestAnimationFrame` (Motion layout animations, `onUpdate`, drag-driven motion values) | Main thread, always |
| WAAPI (`element.animate()`, Motion's `animate()` and `motion/react` for `opacity`/`transform`/`clip-path`/`filter`) | Can be hardware-accelerated |
| CSS transitions and keyframes | Can be hardware-accelerated |

Hardware acceleration means the animation keeps running smoothly whatever JavaScript is doing. Reliably accelerated: `transform`, `opacity`. Gaining support: `filter`, `clip-path`, `background-color`.

**Watch for motion that runs while the page works hard**: route changes, fetches, large list renders. Vercel's dashboard animated its active tab indicator with a shared layout animation while the next page loaded, and it dropped frames; moving it to CSS fixed it. (This app doesn't animate tab indicators at all.)

Motion's independent transforms (`x`, `y`, `scale`, `rotate`) are combined into one accelerated `transform` animation on HTML elements in recent Motion versions (14.x). If they still drop frames on a busy page, use the string form:

```tsx
<motion.div animate={{ transform: "translateX(100px)" }} />  // accelerated in every version
```

These stay on the main thread in every version: `layout`/`layoutId`, `onUpdate`, `transformTemplate`, inertia, and values driven each frame by a motion value (drag, `useTransform`).

Acceleration is progressive enhancement: browsers may decline it. That's no reason to avoid `translateY(100%)` for elements of unknown size; correctness beats a best-effort optimization.

## React: don't animate through state

```tsx
setY(nextY);                                          // one re-render per frame: drops frames
ref.current.style.transform = `translateY(${nextY}px)`; // no re-render
y.set(nextY);                                         // motion value: no re-render
```

Look for state updates inside `requestAnimationFrame`, `pointermove`, `scroll` or drag handlers.

## Two traps that look correct

- **Inherited CSS variables.** Changing a variable on a parent recalculates styles for every descendant. Suspect it whenever a `transform` animation degrades as content grows.
- **Blur.** `filter: blur()` gets expensive fast, especially in Safari. Animated blur stays under 20px; 2–5px softens a crossfade.

## `will-change`

A browser can hand an animation from CPU to GPU mid-flight, shifting it by a pixel at the start or end. `will-change: transform` promotes the element up front. Add it only after you see that shift or measure dropped frames: browsers already promote elements animating `transform`/`opacity`, and every promoted layer costs GPU memory. Put it on the animating element, never on `*` or large containers.

## JS animation is fine

Main-thread animation only suffers while the page is busy. Motion gives springs, exit animations, layout animation and gestures, which CSS can't. The split: CSS for simple motion and anything that plays while the page is busy; Motion for complex, interruptible, gesture-driven motion.

## Diagnose in this order

1. **Which properties animate?** Layout properties first, then `box-shadow`/`border-radius`.
2. **Does the jank coincide with the page being busy?** Move it to CSS/WAAPI.
3. **Is React re-rendering per frame?**
4. **Does it get worse as content grows?** Inherited CSS variable, or too many nodes animating.
5. **Any animated `blur()` above 20px?**
6. **Still shifting?** Now add `will-change: transform` to the animating element.

Confirm with a recording, not by feel: DevTools Performance panel for dropped frames and long tasks, the Animations panel to slow motion down, a real mid-range phone over remote debugging. Desktop CPU throttling models a slow CPU, not a weak GPU.

Report each finding as: element and `file:line`, cause, before, after, and "verified from code" or "needs a device recording". Order by cost: layout before paint, busy-thread before idle.
