# Choreography

The relationships *between* animations when two or more elements move on the same event: order, overlap, timing, and what stays still. A single element's curve and duration are in `../SKILL.md`.

Agents choreograph by adding: every child gets `delay: i * 0.1`, the panel slides in and then its items trickle in. Each piece is smooth; together the user waits for the interface to finish performing. Good choreography is mostly **cutting moving parts and running the rest in parallel**. Sequence only when order carries meaning. A good sequence reads as a *wave*; a bad one reads as a *queue*.

## Rules

1. **One entrance per container.** If the panel slides in, its content is already there. Never animate a parent's entrance *and* stagger its children.
2. **No stagger on high-frequency or keyboard UI.** Dropdown items, menu rows, command palette results, tab content, table rows and board cards appear together. Rows never stagger in when data loads.
3. **No uniform stagger.** Equal delays read as a metronome. Vary timing by importance, with gaps that shrink.
4. **Choreography never blocks interaction.** Everything visible is clickable.
5. **Every sequence survives interruption** (see below).

Where stagger is allowed here: occasional or first-run groups (onboarding steps, an empty state's illustration and actions, a success moment). Budget: 30–80ms between items, the whole group done in ≲300ms; items after the 5th share the 5th's delay.

## Step 1: cast the elements

| Role | What it is | Treatment |
| --- | --- | --- |
| **Lead** | The one thing the user must notice | Moves first, travels most |
| **Support** | Secondary content following the lead | Shorter, smaller motion |
| **Decoration** | Badges, dividers, accents | Fade only, or nothing |
| **Static** | Everything else, including containers whose content animates | Doesn't animate |

More than one lead means a hierarchy problem motion can't solve; say so. Most groups shrink here: a side panel with eight items becomes one move.

## Step 2: relate each pair

```
Same visual object or same moment? ── Yes → TOGETHER (same start, same timing family)
└── No → Does order carry meaning (reading order, cause → effect, one arrives first)?
         ├── No → TOGETHER. Order without meaning is just delay.
         └── Yes → Would both at once look broken (overlap, passing through, two rich views fighting)?
                   ├── Yes → SEQUENCE (second starts just before the first ends)
                   └── No → OVERLAP (stagger)
```

**Carry**: when you can't control a child's motion directly (shared `layoutId` animations), animate the parent and let the children come along.

### Together (the default)

- **A leaving element stops taking space immediately**, so siblings close the gap *while* it fades: `AnimatePresence mode="popLayout"`. Without a library, set it `position: absolute` at its current offset before animating out.
- **Swapping views in one container is a crossfade**, old exiting while new enters: `popLayout`, not the default `sync` mode (which stacks both until the exit ends).
- **Sub-animations of one component share a timing family.** A sheet that opens in 250ms and then resizes in 500ms reads as two objects. Set the family once with `MotionConfig` or one CSS custom property; inner parts may use a lighter curve of the same family.

### Sequence

- **Two dense states in a container changing width *and* height** look chaotic when both are visible: `mode="wait"`.
- **Cause then effect** (a box draws, then its checkmark): start the second just before the first ends, both with `forwards`/`both` fill.

## Step 3: sync secondary motion to the moment that matters

Each supporting animation hooks onto the lead's start, impact or settle, never a delay that "looks about right". Effects land on the event they belong to (the press, not the hover before it). A repeat action skips the buildup.

## Step 4: adapt timing to the size of the change

- **Duration scales with distance**: when a container resizes between views, derive the fade from the delta and clamp it (`clamp(0.15s, Δheight / 500, 0.27s)`).
- **A few finite states**: hardcode per transition; tune by hand rather than by formula.

## Step 5: direction and exits

- **Forward moves content left** (new enters from the right); back moves it right. Next and Back sliding the same way contradicts the action.
- **Pass direction through `custom` on both `AnimatePresence` and the child**, or the exiting element animates with the old direction.
- **Exits are simultaneous, shorter, simpler.** No reverse stagger.
- **An exit matches its entry.**

## Interruption checks

- Re-trigger mid-sequence (click Next twice fast, switch menus while one opens): stop in-flight animations before starting new ones; never stack them.
- Await all resets (`Promise.all`) before chaining anything that follows.
- Rapid view switching can leave two `AnimatePresence` children mounted: every child needs a stable unique `key`.

## Reduced motion

Collapse the choreography: drop delays and movement, keep opacity, let the group appear together. If the sequence *is* the explanation, jump between frames.

## Recipes

### Item leaves, siblings close the gap

```tsx
<ul>
  <AnimatePresence mode="popLayout" initial={false}>
    {chips.map((chip) => (
      <motion.li
        key={chip.id}
        layout
        exit={{ opacity: 0, scale: 0.95 }}
        transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
      >
        {chip.label}
      </motion.li>
    ))}
  </AnimatePresence>
</ul>
```

Use on small, occasional groups (filter chips, selected labels). Not on table rows: deleting a task removes its row instantly and shows the undo toast.

### Non-uniform stagger (first-run / empty-state groups)

```tsx
import { motion, stagger } from "motion/react";

const group = { hidden: {}, show: { transition: { delayChildren: stagger(0.06, { ease: "easeOut" }) } } };
const lead = { hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0, transition: { duration: 0.25, ease: [0.23, 1, 0.32, 1] } } };
const support = { hidden: { opacity: 0, y: 4 }, show: { opacity: 1, y: 0, transition: { duration: 0.2, ease: [0.23, 1, 0.32, 1] } } };

<motion.section variants={group} initial="hidden" animate="show">
  <motion.h2 variants={lead}>No projects yet</motion.h2>
  <motion.p variants={support}>Create one to start tracking work.</motion.p>
  <motion.div variants={support}>{/* primary action */}</motion.div>
</motion.section>
```

Older Motion versions use `staggerChildren: 0.06` instead of `delayChildren: stagger(...)`.

### Direction-aware steps (multi-step flows: MFA setup, onboarding)

```tsx
const [[step, direction], setStep] = useState([0, 0]);
const go = (d: 1 | -1) => setStep(([s]) => [s + d, d]);

const variants = {
  initial: (d: number) => ({ x: `${110 * d}%`, opacity: 0 }),
  active: { x: "0%", opacity: 1 },
  exit: (d: number) => ({ x: `${-110 * d}%`, opacity: 0 }),
};

<MotionConfig transition={{ type: "spring", duration: 0.4, bounce: 0 }}>
  <AnimatePresence mode="popLayout" initial={false} custom={direction}>
    <motion.div key={step} custom={direction} variants={variants} initial="initial" animate="active" exit="exit">
      {content}
    </motion.div>
  </AnimatePresence>
  <motion.div layout>{/* Back / Continue follow the height change */}</motion.div>
</MotionConfig>
```

Inside a small dialog, swap the 110% slide for a crossfade with an 8px shift; the eye barely moves and the change still reads.

### Crossfade inside a resizing container

Height and content swap are one object: same duration, same easing family. Measure with a `ResizeObserver` (or `react-use-measure` if it's already a dependency), animate the wrapper's `height` with `ease-out`, and crossfade the keyed child with `AnimatePresence mode="popLayout"`, its duration derived from the height delta as in Step 4.

## Output for a non-trivial group

Before coding, write the timeline:

| Element | Role | Starts | Duration | Motion | Relationship |
| --- | --- | --- | --- | --- | --- |

Then list what deliberately doesn't move and why, and name the moment to scrub on a recording to judge whether it reads as a wave.
