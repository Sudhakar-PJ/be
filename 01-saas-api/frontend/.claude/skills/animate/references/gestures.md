# Gestures

Drag, swipe and sheet interactions that track the pointer 1:1 and stay interruptible. A gesture is direct manipulation: while the pointer is down, the UI *is* the pointer; when it lifts, physics takes over. Every rule below follows from that split.

## First: build it, or use what exists?

- **Bottom drawer / sheet with drag:** shadcn Drawer (Vaul). It already does momentum dragging, overlay opacity tied to drag progress, velocity-aware dismissal, focus trapping and Escape.
- **Toast swipe:** Sonner (`ask-sonner`).
- **Board reordering (columns, cards):** dnd-kit; see the board section below.
- Build a gesture yourself only when none of these covers it.

## The two phases

```
Pointer down? ── Yes → TRACK: position maps 1:1 to the pointer. No easing, no duration, no spring.
└── No → RELEASE: a spring seeded with the release velocity, or a CSS transition
         when the component is CSS-only (Vaul). Never a keyframe.
```

### Track phase

- **1:1 means 1:1.** Drive position from a `useMotionValue` or direct `transform` writes. A spring while tracking makes the element trail the finger.
- **Write `transform` on the dragged element itself.** A CSS variable on a parent recalculates styles for every descendant each frame; this made Vaul's drag laggy past ~20 items.
- **No React state per move event.** Motion values and direct style writes bypass rendering.
- **Hysteresis before committing:** require ~10px of movement before deciding the drag's direction, then track 1:1. Detect plausible gestures in parallel from the first move and cancel the losers once intent is clear.
- **Rubber-band at edges** instead of a hard stop. Motion: `dragElastic` ≈ 0.2. Hand-rolled:

  ```js
  // The further past the bound, the less the element follows
  function rubberband(overshoot, dimension, constant = 0.55) {
    return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
  }
  ```
- **Pointer capture** once the drag starts, so it continues outside the element.
- **Multi-touch guard:** ignore new touch points while dragging (`if (isDragging) return`), or switching fingers makes the element jump.

### Release phase

- **Velocity handoff.** The element leaves the finger at the speed it was moving: pass the release velocity to the spring. Motion takes absolute px/s (`velocity: info.velocity.y`). APIs that want relative velocity: `gestureVelocity / (target − current)`.
- **One velocity unit: px/s**, from Motion's `info.velocity` (or `distance / elapsedMs * 1000` hand-rolled).
- **Dismiss on distance OR velocity.** Past ~40–50% of the travel dismisses; so does a flick, starting at `velocity > 500` px/s. Tune the flick threshold by feel on a real phone.
- **Project momentum, then snap.** Pick the snap point nearest where the gesture is *going*, not where it was released:

  ```js
  // decelerationRate ≈ 0.998 normal, 0.99 snappier
  function project(velocityPxPerS, decelerationRate = 0.998) {
    return (velocityPxPerS / 1000) * decelerationRate / (1 - decelerationRate);
  }
  const target = nearestSnapPoint(current + project(releaseVelocity));
  ```
- **Bounce only after a drag:** `{ type: "spring", bounce: 0.2, duration: 0.4, velocity }` (0.1–0.2). The same element closed by a button gets `bounce: 0`.
- **Snap-back is fast.** A slow return feels like the UI disagreeing in slow motion.

## Interruptibility

The user must be able to catch a sheet mid-close and drag it back. Springs retarget with their current velocity; keyframes restart from zero. Nothing a gesture can touch uses keyframes.

## Linked values

Derive everything that moves with the drag from the drag's value, never as a separate animation:

```tsx
const y = useMotionValue(0);
const overlayOpacity = useTransform(y, [0, drawerHeight], [1, 0]);
```

## Motion drag props

```tsx
const y = useMotionValue(0);

<motion.div
  drag="y"
  style={{ y }}
  dragConstraints={{ top: 0 }}
  dragElastic={0.2}
  dragMomentum={false}
  onDragEnd={(e, info) => {
    if (info.offset.y > threshold || info.velocity.y > 500) dismiss();
    else animate(y, 0, { type: "spring", duration: 0.4, bounce: 0.2, velocity: info.velocity.y });
  }}
/>
```

`dragMomentum` is on by default; disable it when `onDragEnd` hands the release to its own spring or the element should stop where the finger stops.

## Spatial consistency

An element dismisses in the direction it entered. A sheet from the bottom swipes down; a toast from the bottom-right swipes along its entry axis.

## Board drag-and-drop (dnd-kit)

The board is the app's main gesture surface. Apply the phases above to dnd-kit:

- **Track:** the dragged card follows the pointer 1:1 through dnd-kit's transform (or a `DragOverlay`). Apply it with `CSS.Transform.toString(transform)` on the card itself.
- **Siblings making room:** `useSortable`'s `transition` stays inside the dropdown band (150–250ms) with the `ease-out` curve written out literally (`cubic-bezier(0.23, 1, 0.32, 1)`), since dnd-kit builds the CSS transition string itself.
- **Drop:** the card settles into its slot quickly (≤250ms, `ease-out`); no bounce, since the card snaps to a slot rather than being thrown.
- **Keyboard sorting** (dnd-kit's keyboard sensor) is keyboard-initiated: cards move to their new slot without a drop animation.
- **Status change by drag** is an optimistic update: the card stays where it was dropped, and on a server error it returns to its column. The return is a state correction, so it moves with the same short `ease-out` transition, then the error toast explains.
- **Hover and lift:** no scale or shadow growth on hover. While dragging, a slightly raised shadow on the dragged card is state indication and is fine.
- **Reduced motion:** tracking stays; sibling shuffles and the drop settle become instant.
- **As built (M10, `features/tasks/task-board.tsx`):** `DragOverlay` with `MouseSensor`
  (8 px), `TouchSensor` (200 ms press, 6 px tolerance) and `KeyboardSensor` (Space only, so
  Enter keeps opening the task; `scrollBehavior: "instant"`). Drop: 200 ms
  `cubic-bezier(0.23, 1, 0.32, 1)`; `dropAnimation={null}` for keyboard drops and reduced
  motion. A refused move returns without a transition: the card changes list, so animating
  it would need a FLIP across columns; the toast explains instead.
- **Focus after a keyboard drop:** the card is redrawn in its new column, so dnd-kit's own
  focus restore finds a detached element. Focus the new card's handle when it mounts (only if
  focus is on `body`), and keep that intent until the save settles: a refused save redraws it
  once more.

## Touch checklist

- **Test on a real phone** via the dev server's local IP. Trackpad simulation and a 60Hz monitor hide what a 120Hz phone shows.
- **Hit targets ≥ 44×44px on touch**; enlarge small targets with an invisible `::before` hit area.
- **`touch-action`** on the gesture surface so native scrolling doesn't fight it (`touch-action: pan-y` on a horizontal swipe surface; `none` on a drag handle). `touch-action: manipulation` on buttons and links removes the double-tap delay.
- **Press feedback on pointer-down** (`:active`), not on click: release-time feedback reads as lag.
- **Inputs at 16px or more**, or iOS zooms into them and stays zoomed. Never fix that by disabling zoom.

## Reduced motion

Tracking is direct manipulation and stays. Momentum flings, bounce and decorative motion around the gesture go; release settles with a short opacity/position change.

## When it still feels wrong

A spring that feels "weird" usually needs more damping. A gesture that stutters is a performance problem: check the track-phase rules, then [performance](performance.md). To diagnose a feeling you can't name, record the gesture and scrub it frame by frame.
