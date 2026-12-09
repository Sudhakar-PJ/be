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
  virtualisation or `content-visibility` if rendering slows.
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

- Opening a task from the list or board uses a side **Sheet** (Radix Dialog) about `max-w-xl`
  wide, so the user keeps their place. The task also has its own URL for deep links from
  email.
- Overlay choice: Dialog for a focused input task; AlertDialog for destructive confirmation;
  Sheet for side detail and filters; Popover or HoverCard for small context. A modal is not
  the first answer: inline editing or a sheet usually serves better.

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
