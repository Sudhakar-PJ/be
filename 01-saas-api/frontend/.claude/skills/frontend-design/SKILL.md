---
name: frontend-design
description: Copywriting and anti-cliché rules for every screen of the 01-saas-api frontend, plus distinctive aesthetic direction for its marketing pages (landing, pricing). Use when writing UI copy, labels, errors or empty states, when checking a screen for generated-looking defaults, or when designing a marketing page.
---

# Frontend design

This project overrides the global `frontend-design` skill. Its rules split by surface:

| Surface | What applies |
|---|---|
| App screens (Operate) | **Writing** and **Generated-look defaults** below. Direction, layout, density, type and motion come from `frontend-orchestrator` and `impeccable` (Operate mode). |
| Marketing pages (landing, pricing) | Everything in this file, inside the project's tokens and accessibility gate. |

## Writing (all surfaces)

Words appear in a design for one reason: to make it easier to understand and use. They are design
content, not decoration. Before writing anything, ask what the screen needs to say and how it can
best help the person move through it.

- **The user's language.** Name things by what users understand, not how the system is built. A
  user manages notifications, not webhook config. Specific and legible beats clever.
- **Active voice, exact actions.** A button says what happens: "Save changes", not "Submit". An
  action keeps its name through the whole flow: the "Publish" button produces a "Published" toast.
  The interface's vocabulary is its signposting; keep it consistent screen to screen.
- **Failure and emptiness give direction.** Say what went wrong and how to fix it, in the
  interface's voice. Errors don't apologise and are never vague. An empty screen is an invitation
  to act.
- **Tone:** plain verbs, sentence case, no filler. Each written element does exactly one job.
- **Real content.** Use the product's real labels, states and data shapes (from the API types);
  never lorem ipsum or invented brand names.

## Generated-look defaults (all surfaces)

AI-generated design clusters around traits that appear whatever the subject. Each is legitimate
when a brief asks for it; reaching for one by default reads as generated:

1. a warm cream background (near #F4F1EA) with a high-contrast serif display and a terracotta or
   clay accent (near #D97757);
2. a near-black background with one acid-green or vermilion accent;
3. a broadsheet layout with hairline rules, zero radius and dense newspaper columns;
4. the SaaS-card kit: content chopped into identical rounded cards, one radius on everything, the
   same soft grey shadow (`rgba(0,0,0,.1)`) under each, gradient washes as decoration;
5. template chrome: a tracked ALL-CAPS eyebrow above every heading; meta strings joined with
   middle dots; "WORD — fragment" labels; a monospace face for small data labels; a "→" appended
   to button and link text.

Typographic tells to leave out: one accented word in a headline (italic, bold or coloured), all-caps
labels, unnecessary labels above content, and numbered markers (01 / 02 / 03) on content that isn't
a sequence. Structural devices (borders, dividers, numbering, labels) carry information about the
content, never decoration.

In the app, monospace is for task keys, IDs and hashes only; numbers and dates use `tabular-nums`
in the UI sans.

## Marketing pages only

Approach a marketing page as the design lead at a studio known for giving every client a distinct
identity: make deliberate, opinionated choices about palette, typography and layout specific to
this product, and take aesthetic risk where it is justified.

- **Ground it in the subject.** The product's domain, users and vocabulary are where distinctive
  choices come from. Build with real content throughout.
- **The hero** opens with the most characteristic thing in the product's world: a headline, a live
  demo of the task board, an interactive moment. The big-number-with-stats-and-gradient hero is the
  default; use it only if it is truly the best option.
- **Typography carries the personality.** One family or two; if two, clearly distinct. Choose them
  deliberately rather than the families you'd reach for anywhere, set a clear scale, and use display
  type as an active part of the design. Lines under 80 characters; serif body gets a little more
  line-height.
- **Motion:** one orchestrated moment (one page-load sequence or one reveal) lands better than
  scattered effects. Fade-and-slide entrances on every section and hover transitions on every card
  read as generated. Motion that answers a person's action is welcome. Implementation follows the
  `animate` skill; GSAP is not installed and needs the user's approval first.
- **Spend boldness in one place.** One memorable element; everything around it quiet and
  disciplined. Before finishing, remove one accessory.

Work in two passes. First, a compact plan: palette (4–6 named values, mapped onto the project
tokens), type and roles, a layout concept with short ASCII wireframes and alignment, and the
principles that make this page specific. Review the plan against the brief: anything that reads like
the default you'd produce for any similar page gets revised, with a note on what changed and why.
Then build, and critique the result from browser captures.

The quality floor holds everywhere: responsive to mobile, visible keyboard focus, reduced motion
respected, contrast passing, project tokens used.
