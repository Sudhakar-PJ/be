# Product UI patterns

Patterns for the app's working screens (tables, board, filters, sheets, settings). Tokens come
from `tokens.md`; motion from the `animate` skill.

## Colour budget

- About 60% structural canvas (`bg-background`), 30% secondary structure (`bg-card`,
  `bg-muted`, `border-border`, sidebars, inputs), 10% intent (`bg-primary`, focus rings,
  selection, the active nav item).
- Colour carries meaning: status, selection, focus, the primary action. Surfaces stay neutral.
- Status pills use the subtle/text pairs: `bg-success-subtle text-success-text`, and so on.
  Neutral or informational: `bg-muted text-muted-foreground`.

## Typography roles

| Role | Rule |
|---|---|
| UI and body | The one UI sans chosen in `DESIGN.md`. Table text 13–14px; body 14px; form inputs 16px. |
| Numbers, dates, counts | Same sans with `tabular-nums`, so columns don't jitter. |
| Task keys, IDs, hashes | Monospace (`font-mono`). Nothing else is monospace. |
| Headings | Same sans, semibold, `tracking-tight`. A short fixed scale; no display faces in labels or data. |

Labels are sentence case. Nothing smaller than 12px.

## Data tables

- **Sticky header** on a solid surface: `sticky top-0 z-10 bg-background` with a bottom
  border. No translucency or backdrop blur.
- **Row height** 36–40px. Hover is a colour change only (`hover:bg-muted/50`), never a lift,
  scale or shadow.
- **Alignment:** left for text, names, titles and status; right for numbers, amounts and
  row action menus. Dates and timestamps: right-aligned when they're a column of values to
  compare.
- **Selection** is visible without colour alone (checkbox plus row tint).
- **Long lists** (over ~50 rows): keyset-paginated infinite scroll from the API, and
  virtualisation or `content-visibility` if rendering slows. The task table
  (`features/tasks/task-table.tsx`) is the pattern: `useWindowVirtualizer` (the page scrolls,
  so the header can stick), spacer rows above and below to keep real `<table>` semantics,
  rows measured (`measureElement`, falling back to the estimate when a row measures 0),
  overscan 6 (12 dropped frames on fast wheel flicks), next page fetched 30 rows before the
  end.
- **Narrow screens:** columns give way so the table never scrolls sideways. Leave them out of
  the DOM (a `max-width` media query hook) rather than hiding cells with CSS: a
  `table-layout: fixed` table still reserves width for `display: none` cells and `<col>`s.
  Widths go on the header cells (the fixed layout reads the first row).
- **Wrapper:** `overflow-x-clip`, not the shadcn `Table`'s `overflow-x-auto` container, which
  becomes the sticky header's scroll parent and stops it sticking.
- Truncate long titles with `truncate` inside a `min-w-0` flex child; the full text is
  available on hover or in the detail view.

## Filters and search

- Active filters render as removable chips with a one-click remove control (an accessible
  button with a label like "Remove filter: Assignee").
- Search input debounces 300ms before calling the API. Free workspaces share 60 requests a
  minute, so never query per keystroke.
- Filters, search, sort, tab and cursor live in the URL (TanStack Router search params), so a
  reload or shared link restores the view.

## Task detail

- Opening a task from the list or board uses a side **Sheet** (Radix Dialog), `sm:max-w-2xl`,
  so the user keeps their place. The open task is a search param (`?task=`): Back closes it
  and the link can be shared. The task also has its own page for deep links from email
  (`features/tasks/task-detail.tsx` is shared by both).
- One form, one Save: edits collect, a sticky Save/Discard bar appears while dirty, and a
  concurrent save shows the conflict view instead of overwriting (api-session rule 10).
- Rows inside a narrow sheet: on phones a status shows its rail only (label `sr-only`), or the
  title gets squeezed to nothing.
- Overlay choice: Dialog for a focused input task; AlertDialog for destructive confirmation;
  Sheet for side detail and filters; Popover or HoverCard for small context. A modal is not
  the first answer: inline editing or a sheet usually serves better.

## Board

- One column per status, each its own paged list with the list view's filters (less status).
  Columns `w-72`, capped at 80vw so on phones the next column peeks in; the row of columns
  scrolls sideways inside a `relative` container (see below), never the page.
- A card's title link is its one tab stop and its keyboard drag handle: Enter opens the task,
  Space picks the card up. The link covers the card (`after:absolute after:inset-0` on the
  link, `relative` on the card), so a click anywhere opens it and a drag anywhere moves it.
- Visually hidden text is absolutely positioned: inside an unpositioned `overflow-x-auto`
  container it escapes the clip and widens the page. Make such containers `relative`.

## Destructive actions

| Action | Pattern |
|---|---|
| Delete a task, remove a filter, archive | Act immediately, show an undo toast (Sonner action). The backend keeps deleted items in trash for 30 days. |
| Delete a project or workspace, remove a member, revoke a token, anything irreversible | AlertDialog where the user types the resource name to enable the confirm button. |

## Empty states

Every empty list says what belongs there and offers the action that fills it ("No tasks yet"
plus a "Create task" button). Use the shadcn `Empty` component. No dead ends.

## Sanity check before showing a screen

1. The eye goes page title → primary action or key figure → content.
2. Numbers use `tabular-nums`; only keys and IDs are monospace.
3. Every destructive action follows the table above.
4. Targets are at least 32×32px on desktop, 44×44px on touch.
5. Every empty state has a next action.
