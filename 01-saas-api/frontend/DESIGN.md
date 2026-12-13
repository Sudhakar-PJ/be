---
name: Docket
description: A multi-tenant issue tracker for small software teams, drawn as a kept record.
colors:
  # Light mode. Source of truth: src/index.css (:root). Dark values follow in the -dark keys.
  paper: "oklch(0.992 0.002 250)"
  ink: "oklch(0.22 0.02 258)"
  ink-blue: "oklch(0.47 0.13 258)"
  ink-blue-ring: "oklch(0.55 0.13 258)"
  graphite: "oklch(0.49 0.02 258)"
  ruled-line: "oklch(0.905 0.008 250)"
  field-line: "oklch(0.64 0.015 255)"
  field-fill: "oklch(0.85 0.012 250)"
  margin-tint: "oklch(0.962 0.006 250)"
  binding: "oklch(0.968 0.006 250)"
  popover-white: "oklch(1 0 0)"
  done-green: "oklch(0.512 0.134 149.9)"
  caution-amber: "oklch(0.77 0.165 70.7)"
  void-red: "oklch(0.509 0.193 27.6)"
  overlay-scrim: "oklch(0.22 0.02 258 / 22%)"
  paper-dark: "oklch(0.175 0.012 258)"
  ink-dark: "oklch(0.945 0.006 250)"
  ink-blue-dark: "oklch(0.72 0.12 255)"
  graphite-dark: "oklch(0.72 0.016 252)"
  ruled-line-dark: "oklch(0.29 0.014 258)"
  field-line-dark: "oklch(0.52 0.016 258)"
  done-green-dark: "oklch(0.7 0.15 150)"
  void-red-dark: "oklch(0.69 0.172 22.7)"
  overlay-scrim-dark: "oklch(0.08 0.01 258 / 60%)"
typography:
  page-title:
    fontFamily: "IBM Plex Sans Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    letterSpacing: "-0.01em"
  section-heading:
    fontFamily: "IBM Plex Sans Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
  body:
    fontFamily: "IBM Plex Sans Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  table:
    fontFamily: "IBM Plex Sans Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    fontFeature: "\"tnum\""
  label:
    fontFamily: "IBM Plex Sans Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
  key:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
rounded:
  sm: "3.6px"
  md: "4.8px"
  lg: "6px"
  xl: "8.4px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "6": "24px"
components:
  button-primary:
    backgroundColor: "{colors.ink-blue}"
    textColor: "{colors.popover-white}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  button-destructive:
    backgroundColor: "{colors.void-red}"
    textColor: "{colors.popover-white}"
    rounded: "{rounded.lg}"
    height: "32px"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    height: "32px"
  badge:
    rounded: "{rounded.sm}"
    height: "20px"
    typography: "{typography.label}"
  table-row:
    height: "36px"
    typography: "{typography.table}"
  table-key-cell:
    backgroundColor: "{colors.margin-tint}"
    typography: "{typography.key}"
  sheet-task-detail:
    backgroundColor: "{colors.popover-white}"
    width: "576px"
---

# Design System: Docket

## Overview

**Creative North Star: "The Kept Record"**

Docket treats every task as an entry in a record someone will come back to and rely on. The
screen reads like a well-kept ledger: ruled lines, a tinted margin of keys, numbers that line
up, and a version stamp on every row saying which revision you are looking at. Nothing is
decorative. Precision is the brand: exact alignment, honest states, history in view.

It is dense on purpose. Rows are 36px and table text is 13px, so a small team sees its whole
sprint without scrolling. The density stays calm because colour is rationed: one ink blue for
action and progress, green only for done, red only for danger. Light and dark carry equal
weight; neither is a port of the other, and both pass the same contrast gate.

It refuses the pastel-pill look of the category (rounded coloured status chips, gradients,
glassy blurred overlays) and the enterprise clutter of Jira. The reference points are a
lab notebook and a bank statement, not a marketing site.

**Key Characteristics:**
- Cool slate neutrals with one ink-blue accent (hue 258 throughout).
- IBM Plex Sans for text, IBM Plex Mono for keys, IDs and versions.
- 36px table rows, 13px table text, tabular numbers everywhere.
- Status shown as a five-step rail, not a pill.
- Flat, tonal surfaces; shadow only on things that float.
- Tight corners: 6px controls, about 4px badges.

## Colors

Tokens are OKLCH in `src/index.css`; components use only semantic utilities (`bg-primary`,
`text-success-text`). A committed test (`src/styles/contrast.test.ts`) checks every text pair
at 4.5:1 and graphic pairs at 3:1 in both modes, and `src/styles/raw-colors.test.ts` fails the
build on raw palette classes, hex or arbitrary colours.

### Primary
- **Ink Blue** (`oklch(0.47 0.13 258)`, dark `oklch(0.72 0.12 255)`): primary buttons, links,
  filled steps of the status rail, the selected checkbox. The single voice of "act here" and
  "this has moved forward".

### Neutral
- **Paper** (`oklch(0.992 0.002 250)`, dark `oklch(0.175 0.012 258)`): the page.
- **Ink** (`oklch(0.22 0.02 258)`, dark `oklch(0.945 0.006 250)`): body text.
- **Graphite** (`oklch(0.49 0.02 258)`, dark `oklch(0.72 0.016 252)`): labels, metadata,
  timestamps, column headers.
- **Margin Tint** (`oklch(0.962 0.006 250)`): the key column, muted fills, secondary buttons.
- **Binding** (`oklch(0.968 0.006 250)`, dark `oklch(0.15 0.012 258)`): the sidebar.
- **Ruled Line** (`oklch(0.905 0.008 250)`): table rules, dividers, card borders, empty rail
  steps.
- **Field Line** (`--input`: `oklch(0.64 0.015 255)`, dark `oklch(0.52 0.016 258)`): borders of
  inputs, selects, checkboxes and the scrollbar thumb. Reaches 3:1 against the page and dialogs
  (WCAG 1.4.11), so a field is visible as a field without its label.
- **Field Fill** (`--input-fill`: `oklch(0.85 0.012 250)`, dark `oklch(0.34 0.016 258)`): the
  softer tone shadcn uses for disabled fields and dark-mode field backgrounds. Kept separate so
  darker borders don't make fills heavy.

### Status
Each status has a solid pair (destructive buttons, solid fills) and a subtle pair (badges,
alerts, inline text).
- **Done Green** (`oklch(0.512 0.134 149.9)`, dark `oklch(0.7 0.15 150)`): completed rail steps,
  success toasts. Dark mode has its own, lighter value.
- **Caution Amber** (`oklch(0.77 0.165 70.7)`): retrying, warnings. Always with dark text.
- **Void Red** (`oklch(0.509 0.193 27.6)`, dark `oklch(0.69 0.172 22.7)`): destructive actions,
  errors, Urgent priority.
- **Info** (subtle `oklch(0.955 0.025 255)`, text `oklch(0.43 0.13 258)`): pending, neutral
  notices.

### Named Rules
- **One Ink.** Ink blue is the only accent. A second hue appears only when it carries a status.
- **Colour Means State.** Green means done, red means danger or Urgent, amber means retrying.
  Priority below Urgent is shown by weight (High is medium weight, Low is graphite), not colour.
- **Both Modes Pass.** A token change that fails the contrast gate in either mode is not done.

## Typography

**Text:** IBM Plex Sans Variable. **Data:** IBM Plex Mono 400 and 500. Both are self-hosted
through `@fontsource`; nothing loads from a font CDN.

### Hierarchy
- **Page title** (600, 18px): one per screen, the project or view name.
- **Section heading** (600, 14px): groups within a page and settings sections.
- **Body** (400, 14px, 20px line): forms, descriptions, dialogs. Long text is capped at about
  70ch. Inputs grow to 16px under 768px so iOS does not zoom.
- **Table text** (400, 13px, tabular numbers): every row in the task table.
- **Label** (500, 12px, graphite): column headers, field labels, badge text.
- **Key** (Plex Mono 400, 12px): task keys (`API-142`), correlation IDs, versions, tokens.

### Named Rules
- **Machines Speak Mono.** Anything a person might copy or compare character by character
  (keys, IDs, hashes) is set in Plex Mono and allowed to break anywhere.
- **Numbers Line Up.** Due dates, estimates, counts and versions use `tabular-nums` and sit
  right-aligned in tables.

## Layout

A 4px base grid (Tailwind's default spacing). Common steps: 4, 8, 12, 16, 24px.

- **App shell:** collapsible sidebar on the left (Binding surface), content on Paper. Under
  768px the sidebar becomes a sheet.
- **Task table:** full width, 36px rows (`h-9`, 6px vertical cell padding), sticky header. The
  title column takes the spare width and truncates with a tooltip. Under narrow widths only the
  table scrolls sideways; the page never does (checked at 375px and 320px).
- **Task detail:** a right-hand sheet about 576px wide (`max-w-xl`) laid out as a definition
  list: 7rem label column, value column.
- **Forms:** one column, labels above fields, at most about 28rem wide.

## Elevation & Depth

Flat and tonal. Surfaces separate by tint (Paper, Binding, Margin Tint) and 1px rules, not by
shadow.

### Shadow Vocabulary
- **Float** (`shadow-md` plus a 1px `foreground/10` ring): menus, popovers, select lists.
- **Panel** (`shadow-lg`): sheets and dialogs.

### Named Rules
- **No Glass.** Overlays use the tinted `--overlay` scrim with no backdrop blur
  (22% ink in light mode, 60% near-black in dark).
- **Only Floating Things Cast Shadows.** Cards, tables and inputs have none.

## Shapes

`--radius` is 0.375rem (6px). Derived steps: sm 3.6px, md 4.8px, lg 6px, xl 8.4px.

- Buttons, inputs, selects, cards, table frame: lg (6px).
- Badges: sm (about 4px), never pills.
- Menu items: md.
- Dialogs: xl.
- Status rail segments: square-ended 4px-tall bars with 2px gaps.

## Components

### Buttons
- **Shape:** 6px corners, 32px tall (28px small), 44px under a coarse pointer.
- **Primary:** Ink Blue fill, near-white text.
- **Destructive:** solid Void Red with light text (dark mode: lifted red with dark text).
- **Outline / Secondary / Ghost:** ruled border, Margin Tint fill, or no fill; all darken by
  one tonal step on hover.
- **Focus:** a 3px full-strength ring in `--ring` plus a ring-coloured border.
- **Press:** 1px downward nudge.

### Badges
- **Style:** 20px tall, 4px corners, 12px medium label. Subtle status pair for status
  (Delivered, Retrying, Failed, Pending); Ink Blue fill only for roles like Owner.

### Inputs / Fields
- **Style:** 32px (44px under a coarse pointer, like buttons), Field Line border (3:1),
  transparent fill (Field Fill at 30% in dark), 6px corners.
- **One-time codes:** six 40px boxes (44px under a coarse pointer), digits in Plex Mono 16px.
  A wrong code empties the boxes and puts the caret back in the first.
- **Passwords:** a show/hide toggle inside the field's right edge; paste always works.
- **Focus:** ring-coloured border plus 3px ring.
- **Error:** Void Red border and ring, with a message below that names the fix
  ("Use 2–10 uppercase letters or digits, like API or CORE1.").
- **Disabled:** muted fill, graphite text, with a help line explaining why.

### Task Table (signature)
- 36px rows, 13px text, ruled lines between rows, selected rows tinted.
- **Key column:** Margin Tint background, Plex Mono, so keys read as a margin.
- **Version stamp:** last column, `v7 · 2h ago`, the version in Ink and the age in Graphite.
  It is the visible face of the API's optimistic concurrency (`If-Match`).

### Status Rail (signature)
- Five segments, Backlog → Done. Filled steps are Ink Blue; all five turn Done Green when done;
  empty steps use Ruled Line. Canceled shows an empty rail and a struck-through graphite label.
- The rail is `aria-hidden`; the text label next to it carries the meaning.

### Toasts (Sonner)
- Icon in the status text colour. Errors give a recovery step and put the correlation ID on its
  own Plex Mono line, with a Copy details action. Deletions offer Undo.

### Navigation
- Sidebar on Binding, 14px items, the active item on the sidebar accent fill. Collapses to an
  icon rail on desktop and a sheet on mobile.

## Do's and Don'ts

### Do:
- **Do** use semantic tokens only (`bg-primary`, `text-destructive-text`), never palette classes.
- **Do** put keys, IDs and versions in Plex Mono and numbers in `tabular-nums`.
- **Do** show status with the Status Rail plus its text label.
- **Do** show the version stamp wherever a record can be edited.
- **Do** make every target at least 32px, and 44px under a coarse pointer.
- **Do** check both modes against the contrast gate before calling a token change done.

### Don't:
- **Don't** use rounded pill badges or coloured status chips.
- **Don't** blur behind overlays or use glass, gradients or gradient text.
- **Don't** add a second accent hue for decoration.
- **Don't** put shadows on cards, tables or inputs.
- **Don't** colour priorities other than Urgent.
- **Don't** use a font CDN; fonts are self-hosted.
