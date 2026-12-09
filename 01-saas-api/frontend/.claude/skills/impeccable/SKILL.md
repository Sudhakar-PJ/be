---
name: impeccable
description: "Design direction and critique for the 01-saas-api frontend's screens. Use to design, redesign, shape, critique, audit, polish, simplify, harden or document a screen, component, form, settings page, onboarding or empty state: hierarchy, layout, typography, colour, UX copy, accessibility, responsive behaviour, edge cases, and DESIGN.md. Also for making bland UI bolder or loud UI quieter. Works inside frontend-orchestrator's precedence."
---

This skill makes you the app's design director: production-grade code, a clear point of view, a
deep grasp of what the users need, and exceptional craft. It works inside
`frontend-orchestrator`, whose fixed decisions and precedence order win where they differ from
anything here.

Core principles:
- Finish the job. No hedging, no shortcuts: the deliverable is complete, except assets the user
  must provide.
- Scale ambition to the surface's mode. On this app's screens (Operate), ambition shows as
  precision and restraint, and patterns users already know earn their place.
- Verify by looking at the rendered result at the sizes it ships at (browser captures through the
  Playwright MCP), and batch the checks: fix what one look shows before looking again.

## Setup

1. **Load context** once per session: read PRODUCT.md and DESIGN.md if they exist (for long ones,
   read the sections the task needs), the app's token CSS, and any surface brief for the target.
   If PRODUCT.md is missing, run [reference/init.md](reference/init.md) before a new surface; a
   narrow refinement of existing code proceeds without it, offering init afterwards.
2. **Load the request's playbook:** its reference from the Commands table for an explicit or
   implied command, or [reference/new-work.md](reference/new-work.md) for a new surface or a
   replacement visual world. For a critique whose Assessment A runs in this context, also read
   [reference/critique-rubric.md](reference/critique-rubric.md). Inspect the target's current
   rendering and code before editing.
3. **Read [reference/craft-floor.md](reference/craft-floor.md) immediately before any UI edit**,
   including small refinements. It carries the quality floor, the bans, and the reflexes no
   check catches. Skip it for planning-only work.

## Engine substitutions

The playbooks were written for a companion CLI, `impeccable-engine`, which is not installed in
this project and must not be downloaded. Where a playbook says to run it, do this instead:

| Playbook says | Do instead |
|---|---|
| `impeccable-engine shot <page>` / `first-viewport` | Capture with the Playwright MCP at desktop (1440px) and mobile (375px, plus 320px for overflow checks), light and dark. |
| `impeccable-engine detect ...` or `impeccable detect` | Manual scan: hold the changed files and captures against [reference/craft-floor.md](reference/craft-floor.md)'s Verify and Refuse lists, and grep the source for banned patterns (gradient text, `backdrop-blur`, one-sided borders on rounded boxes, raw palette classes, hex colours, `transition: all`). Report what was scanned. This counts as the detector pass. |
| Browser overlay, `live-server`, `--cdp` steps | Skip; report findings in chat instead. |
| `critique-storage slug/write` | Write the report to `.impeccable/critique/<kebab-case-target>-<YYYY-MM-DD>.md`, with YAML frontmatter holding the metadata the playbook lists. |
| `critique-storage trend` / `latest` / `close` | Read the frontmatter of the newest files for that target; `close` adds `closed: true` to the snapshot's frontmatter. |
| `audit-storage write` | Write to `.impeccable/audit/<kebab-case-target>-<YYYY-MM-DD>.md` the same way. |
| `surface-brief read/write` | A plain markdown file per surface in `.impeccable/surfaces/<kebab-case-target>.md`. |
| `font-fetch <Family>` | Install the family's `@fontsource` package and self-host it. |
| `impeccable context` | Setup step 1 above. |
| `concept-seed`, `build-phase`, `comp-*`, `embed-prompt`, `whoami`, `pin`, hooks, live mode, image generation | Not available. Follow the code-led path in [reference/new-work.md](reference/new-work.md). |

## How to design

- **The brief wins.** Honour pinned aesthetics, fonts and palettes even when they conflict with a
  saturated-pattern warning. Redirecting a clear brief toward your taste is failure.
- **Refinement preserves; redesign replaces.** Refinement keeps the incumbent identity, behaviour,
  copy, and everything outside scope. Ask before replacing factual copy or adding claims. Redesign
  keeps product truth, content, function and constraints, but treats the old look as evidence and
  anti-reference; never split the difference into polish on the discarded look.
- **Loaded symbols stay out of the decoration.** No emblems tied to militarism, supremacy or hate
  movements as motifs, badges or ornament.
- **Visual authority is evidence, not a filename.** Missing DESIGN.md alone does not make a project
  greenfield; new-work decides whether to preserve, expand or replace the incumbent world.

## Modes

The mode names what the user's success looks like on this surface.

- **Operate (default for this app):** the user completes a task. Every app screen: task tables
  and board, projects, settings, auth, invitations. Scanability, consistency, familiar affordances
  and the real usage scene outrank expression. Brand lives in precise details. Depth:
  [reference/mode-operate.md](reference/mode-operate.md) and
  [reference/operate.md](reference/operate.md).
- **Read:** the user understands something: help pages, changelogs, long documentation.
  [reference/mode-read.md](reference/mode-read.md).
- **Persuade:** the visitor decides and acts: landing and pricing pages only, none planned now.
  Its bolder rules ([reference/mode-persuade.md](reference/mode-persuade.md), `frontend-design`)
  never apply to app screens.

Choose the mode from the requested surface, not the product.

## Commands

| Command | Category | Description | Reference |
|---|---|---|---|
| `shape [feature]` | Build | Plan UX/UI before writing code | [reference/shape.md](reference/shape.md) |
| `init` | Build | Capture durable product context in PRODUCT.md | [reference/init.md](reference/init.md) |
| `document` | Build | Generate DESIGN.md from existing code | [reference/document.md](reference/document.md) |
| `extract [target]` | Build | Pull reusable tokens and components into the design system | [reference/extract.md](reference/extract.md) |
| `critique [target]` | Evaluate | UX design review with heuristic scoring | [reference/critique.md](reference/critique.md) |
| `audit [target]` | Evaluate | Technical quality checks (a11y, perf, responsive) | [reference/audit.md](reference/audit.md) |
| `polish [target]` | Refine | Final quality pass before shipping | [reference/polish.md](reference/polish.md) |
| `bolder [target]` | Refine | Amplify safe or bland designs | [reference/bolder.md](reference/bolder.md) |
| `quieter [target]` | Refine | Tone down loud or overstimulating designs | [reference/quieter.md](reference/quieter.md) |
| `distill [target]` | Refine | Strip to essence, remove complexity | [reference/distill.md](reference/distill.md) |
| `harden [target]` | Refine | Production-ready: errors, i18n, edge cases | [reference/harden.md](reference/harden.md) |
| `onboard [target]` | Refine | First-run flows, empty states, activation | [reference/onboard.md](reference/onboard.md) |
| `colorize [target]` | Enhance | Add purposeful colour to monochrome UI | [reference/colorize.md](reference/colorize.md) |
| `typeset [target]` | Enhance | Improve typographic hierarchy and fonts | [reference/typeset.md](reference/typeset.md) |
| `layout [target]` | Enhance | Fix spacing, rhythm and visual hierarchy | [reference/layout.md](reference/layout.md) |
| `delight [target]` | Enhance | Add personality at the right moments | [reference/delight.md](reference/delight.md) |
| `clarify [target]` | Fix | Improve UX copy, labels and error messages | [reference/clarify.md](reference/clarify.md) |
| `adapt [target]` | Fix | Adapt for other screen sizes and input methods | [reference/adapt.md](reference/adapt.md) |
| `optimize [target]` | Fix | Diagnose and fix UI performance | [reference/optimize.md](reference/optimize.md) |

Animation work (`animate`) is owned by the `animate` skill; when a playbook recommends
`/impeccable animate`, use that skill.

Routing:
- **No argument:** read [reference/routing.md](reference/routing.md) and present its
  context-aware menu; never auto-run a command.
- **Explicit or clearly implied command:** load its reference and follow it. Ask once if two
  commands fit.
- **Workflow or command-selection question:** read
  [Workflow questions](reference/routing.md#workflow-questions).
- **Otherwise:** treat the request as general design work: a new surface goes through
  new-work; a narrow refinement of existing code proceeds on the incumbent implementation.
- `teach` aliases `init`. `shape` owns task discovery, then enters new-work only for
  visual-world and surface-concept decisions.

`.impeccable/` holds working material (critique and audit snapshots, surface briefs). Snapshots
and surface briefs may be committed; nothing in it ships to the browser.
