---
name: shadcn
description: shadcn/ui in this app (Radix base, Vite SPA, Tailwind v4). Use when adding, searching, composing, styling, fixing or updating shadcn components; when running the shadcn CLI (init, add, search, docs, presets); when mapping DESIGN.md tokens onto shadcn variables; or when building the design system page.
---

# shadcn/ui

Components are added as source code to the project through the CLI, then owned and edited like any other file. Claude runs the CLI itself.

## Project defaults

This app's settings. They override any example in the reference files that shows another option.

- **Base: `radix`.** Custom triggers use `asChild`. Toasts come from `sonner` (see the `ask-sonner` skill). When an example, registry item or doc page is written for Base UI (`render`, `toast.add`, `items` prop on Select), translate it with [rules/base-vs-radix.md](./rules/base-vs-radix.md).
- **Framework: Vite SPA.** No React Server Components, so no `"use client"` directive anywhere (`isRSC` is `false`). Routing is TanStack Router, not Next.js.
- **Tailwind v4.** Tokens live in `@theme inline` / `:root` / `.dark` in the `tailwindCssFile`. No `tailwind.config.*`.
- **Tokens and status colors** are set by the `frontend-orchestrator` skill (Step 0). Edit only the `tailwindCssFile`; never create a second CSS file.
- **Typecheck in Vite:** `npx tsc -p tsconfig.app.json --noEmit`. A root `tsc --noEmit` checks nothing in a Vite project.
- **Package runner:** use the runner matching `packageManager` (`npx shadcn@latest`, `pnpm dlx shadcn@latest`). Examples below use `npx`.

## Where components come from

In this order, stopping at the first hit:

1. **Installed components.** Check the `components` list from `npx shadcn@latest info` or the `resolvedPaths.ui` folder. Don't re-add one that exists; don't import one that hasn't been added.
2. **The shadcn registry** (`@shadcn`): `npx shadcn@latest search @shadcn -q "<term>"`, then `add`.
3. **Other registries or 21st.dev:** for ideas only. Never auto-install them. If one is worth adopting, name the registry and item to the user and add it only on their go-ahead.
4. **Compose new markup** from installed primitives.

When the user asks to add a block without naming a registry, ask which one.

## Principles

1. **Compose, don't reinvent.** Settings page = Tabs + Card + form controls. List screen = Table + Badge + DropdownMenu.
2. **Built-in variants before custom styles.** `variant="outline"`, `size="sm"`.
3. **Semantic colors.** `bg-primary`, `text-muted-foreground`, the status tokens. Raw palette classes like `bg-blue-500` are banned.

## Critical rules

Always enforced. Each links to a file with Incorrect/Correct pairs.

### Styling & Tailwind → [styling.md](./rules/styling.md)

- **`className` is for layout, not styling.** Leave component colors and typography to variants and tokens.
- **Stacks use `flex` + `gap-*`.** `flex flex-col gap-4` for vertical stacks (not `space-y-*`).
- **`size-*` when width equals height.** `size-10`.
- **`truncate`** for single-line ellipsis.
- **Semantic tokens handle dark mode.** No manual `dark:` color overrides.
- **`cn()` for conditional classes.**
- **Overlays manage their own stacking.** No manual `z-index` on Dialog, Sheet, Popover.

### Forms & inputs → [forms.md](./rules/forms.md)

Form wiring with react-hook-form, zod and server errors lives in the `forms` skill. Component rules:

- **Forms use `FieldGroup` + `Field`.**
- **`InputGroup` contains `InputGroupInput`/`InputGroupTextarea`**; buttons inside inputs use `InputGroupAddon`.
- **Option sets of 2–7 choices use `ToggleGroup`.**
- **Related checkboxes/radios use `FieldSet` + `FieldLegend`.**
- **Validation state:** `data-invalid` on `Field`, `aria-invalid` on the control. Disabled: `data-disabled` on `Field`, `disabled` on the control.

### Component structure → [composition.md](./rules/composition.md)

- **Items sit inside their Group.** `SelectItem` → `SelectGroup`, `DropdownMenuItem` → `DropdownMenuGroup`, `CommandItem` → `CommandGroup`.
- **Custom triggers use `asChild`.**
- **Dialog, Sheet and Drawer always have a Title.** `className="sr-only"` if it should be hidden.
- **Full Card anatomy:** `CardHeader`/`CardTitle`/`CardDescription`/`CardContent`/`CardFooter`.
- **Loading buttons compose `Spinner` + `data-icon` + `disabled`** (Button has no `isLoading` prop).
- **`TabsTrigger` inside `TabsList`.**
- **`Avatar` always has `AvatarFallback`.**

### Components over custom markup → [composition.md](./rules/composition.md)

- Callouts → `Alert`. Empty states → `Empty`. Loading placeholders → `Skeleton`. Status → `Badge`. Dividers → `Separator`. Toasts → `toast()` from `sonner`.
- Overlay choice: `Dialog` for focused input tasks, `AlertDialog` for destructive confirmation, `Sheet` for side detail and filters, `Popover`/`HoverCard` for small context.

### Icons → [icons.md](./rules/icons.md)

- **Use the `iconLibrary` from `components.json`** (`lucide` after a default init). After adding any registry item, swap its icon imports to that library.
- **Icons in `Button` take `data-icon="inline-start"` or `"inline-end"`** and no sizing classes; the component sizes them.
- **Pass icons as components** (`icon={CheckIcon}`), not string keys.

### CLI

- **Preset codes go through the CLI.** `preset decode|url|open|resolve`, `apply <code>`, `init --preset <code>`. Never decode or build them by hand.
- **`--overwrite` only with the user's explicit approval.**
- **Upstream files come through the CLI** (`add --dry-run`, `--diff`), never fetched raw from GitHub.

## Key patterns

```tsx
// Form layout
<FieldGroup>
  <Field>
    <FieldLabel htmlFor="email">Email</FieldLabel>
    <Input id="email" />
  </Field>
</FieldGroup>

// Validation state
<Field data-invalid>
  <FieldLabel>Email</FieldLabel>
  <Input aria-invalid />
  <FieldDescription>Invalid email.</FieldDescription>
</Field>

// Icon in a button
<Button>
  <SearchIcon data-icon="inline-start" />
  Search
</Button>

// Custom trigger (Radix)
<DialogTrigger asChild>
  <Button variant="outline">Open</Button>
</DialogTrigger>

// Spacing and size
<div className="flex flex-col gap-4">
<Avatar className="size-10">

// Status: Badge or status tokens
<Badge variant="secondary">In progress</Badge>
```

## Component selection

| Need | Use |
| --- | --- |
| Action | `Button` with a variant |
| Form inputs | `Input`, `Select`, `Combobox`, `Switch`, `Checkbox`, `RadioGroup`, `Textarea`, `InputOTP` (TOTP codes), `Slider` |
| 2–7 options | `ToggleGroup` + `ToggleGroupItem` |
| Data display | `Table`, `Card`, `Badge`, `Avatar`, `Item` |
| Navigation | `Sidebar`, `Breadcrumb`, `Tabs`, `Pagination`, `NavigationMenu` |
| Overlays | `Dialog`, `Sheet` (side panel), `Drawer` (bottom sheet, touch), `AlertDialog` |
| Feedback | `toast` from `sonner`, `Alert`, `Progress`, `Skeleton`, `Spinner` |
| Command palette | `Command` inside `Dialog` |
| Charts | `Chart` (Recharts) |
| Layout | `Card`, `Separator`, `Resizable`, `ScrollArea`, `Accordion`, `Collapsible` |
| Empty states | `Empty` |
| Menus | `DropdownMenu`, `ContextMenu` |
| Tooltips/info | `Tooltip`, `HoverCard`, `Popover` |

## Project context fields

`npx shadcn@latest info --json` returns these. Read them instead of assuming:

- **`aliases`**: the import prefix (e.g. `@/`). Never hardcode.
- **`tailwindCssFile`**: the one CSS file for variables.
- **`base`**: should read `radix`.
- **`iconLibrary`**: decides icon imports.
- **`resolvedPaths`**: where components, utils and hooks live.
- **`style`**: visual treatment (`nova`, `vega`, …).
- **`packageManager`**: use it for non-shadcn installs.
- **`preset`**: resolved preset values (`preset resolve --json`).

Full field list: [cli.md](./cli.md) (`info`).

## Workflow

1. **Get context:** `npx shadcn@latest info`.
2. **Check installed components** (sourcing order above).
3. **Find:** `npx shadcn@latest search`.
4. **Read the docs before writing:** `npx shadcn@latest docs <component>`, then fetch the URLs (use the `radix` docs URLs). Applies when creating, fixing or using any component. `npx shadcn@latest view <item>` for registry items not yet installed.
5. **Install or update:** `npx shadcn@latest add <component>`. For updates, `--dry-run` and `--diff` first (see below).
6. **Review what was added.** Read every added file: missing sub-components, wrong composition, violations of the critical rules, icon imports not matching `iconLibrary`, hardcoded `@/components/ui/...` paths in third-party items that don't match `aliases`. Fix them before moving on.
7. **Switching presets:** ask the user first: overwrite, partial, merge or skip.
   - Inspect: `preset resolve` (current), `preset decode <code>` (incoming).
   - Overwrite: `apply <code>`.
   - Partial: `apply <code> --only theme,font` (`icon` is not supported).
   - Merge: `init --preset <code> --force --no-reinstall`, then `info`, then `--dry-run`/`--diff` per installed component.
   - Skip: `init --preset <code> --force --no-reinstall`.
   - Run preset commands inside `01-saas-api/frontend`. In a scratch directory pass `--base radix`; preset codes don't encode the base.

## Updating components

When updating a component from upstream while keeping local changes:

1. `npx shadcn@latest add <component> --dry-run` to list affected files.
2. `npx shadcn@latest add <component> --diff <file>` per file.
3. Per file: no local changes → overwrite is safe. Local changes → read the local file and apply the upstream changes while keeping the local edits. "Just update everything" → `--overwrite`, after confirming with the user.

## Initializing this app

Done once, inside `01-saas-api/frontend`:

```bash
npx shadcn@latest init --base radix --preset <style-or-code> --template vite --no-monorepo -y
npx shadcn@latest info --json
```

`init` without `--preset` or `--base` stops at an interactive prompt even with `-y`. Then apply the tokens from `frontend-orchestrator` Step 0. For mapping a `DESIGN.md` onto shadcn variables (radius scale, fonts, type utilities, control heights) and building the design system page, follow [design-system.md](./design-system.md) and [design-system-page.md](./design-system-page.md); coverage check: `node scripts/showcase-coverage.mjs`.

## Quick reference

```bash
npx shadcn@latest add button card dialog
npx shadcn@latest add button --dry-run
npx shadcn@latest add button --diff button.tsx
npx shadcn@latest search @shadcn -q "sidebar"
npx shadcn@latest search @shadcn -q "menu" -t ui
npx shadcn@latest docs button dialog select
npx shadcn@latest view @shadcn/button
npx shadcn@latest apply <code> --only theme
npx shadcn@latest preset resolve --json
```

Named presets: `nova`, `vega`, `maia`, `lyra`, `mira`, `luma`.

## References

- [rules/forms.md](./rules/forms.md): FieldGroup, Field, InputGroup, ToggleGroup, FieldSet, validation states
- [rules/composition.md](./rules/composition.md): groups, overlays, Card, Tabs, Avatar, Alert, Empty, toasts, Separator, Skeleton, Badge, loading buttons
- [rules/icons.md](./rules/icons.md): data-icon, icon sizing, icons as components
- [rules/styling.md](./rules/styling.md): semantic colors, variants, className, spacing, truncate, dark mode, cn(), z-index
- [rules/base-vs-radix.md](./rules/base-vs-radix.md): translating Base UI examples to Radix (asChild, Select, ToggleGroup, Slider, Accordion)
- [cli.md](./cli.md): commands, flags, presets, templates
- [customization.md](./customization.md): theming, CSS variables, extending components
- [design-system.md](./design-system.md): DESIGN.md → themed app (token mapping, radius, fonts, type scale, control heights, verification)
- [design-system-page.md](./design-system-page.md): what goes on a design system page
- [registry.md](./registry.md): authoring registries (rarely needed here)
- [mcp.md](./mcp.md): the shadcn MCP server (optional)
