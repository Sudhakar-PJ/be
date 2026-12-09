---
name: frontend-orchestrator
description: >-
  Entry point for any UI work in the 01-saas-api frontend (React + Vite SPA, shadcn on Radix,
  Tailwind v4). Use before building or restyling a page, screen, component, table, task board,
  dialog, form, settings page or design tokens in this app. Routes to the specialised skills
  and holds the precedence order that settles conflicts between them.
---

# Frontend orchestrator

The single router for UI work in this app. It fixes the decisions every other skill builds
on, says which skill owns which kind of work, and settles conflicts between skills with a
binding precedence order.

## Fixed decisions (already made, don't revisit)

- **Runtime:** React + Vite SPA, TypeScript strict. TanStack Router (typed routes and search
  params), TanStack Query (server state). No Next.js, no server components, no `"use client"`.
- **UI kit:** shadcn/ui on the **Radix** base (`npx shadcn@latest init --base radix`), with
  Sonner for toasts.
- **Styling:** Tailwind CSS v4. Tokens in the app's main CSS file via `@theme inline`, values
  in OKLCH. No `tailwind.config.ts`.
- **Forms:** react-hook-form + zod (skill `forms`).
- **API:** `openapi-fetch` with types generated from the backend's `/openapi.json`
  (skill `api-session`).
- **Scope:** product UI for signed-in users, plus auth and invitation pages. No marketing site
  is being built now.

## Step 0: tokens before components

Before the first screen exists, the design foundations module sets the tokens. Every later
component consumes them.

1. **Pick the baseline theme.** shadcn neutral by default. Other themes from the workspace
   `design-systems` registry may be used only as a source of values: open the one chosen theme
   file, copy its values into the tokens, and trust the theme file over the catalog's
   one-line summary (the summaries don't match the files). Take palette and type from it,
   never its glass, gradient or hard-shadow treatments.
2. **Merge, don't overwrite.** `shadcn init` generates the CSS file; merge the additions in
   [references/tokens.md](references/tokens.md) into it. shadcn components depend on
   `--popover`, `--secondary`, `--accent`, `--input` and `--ring`.
3. **Pass the contrast gate.** Every foreground/background pair reaches 4.5:1 (3:1 for large
   text and UI shapes), including `--muted-foreground` on `--muted`. Retune any theme that
   misses.
4. **Document in `DESIGN.md`.** The CSS tokens are the single source of design truth;
   `DESIGN.md` explains them (the choices and the reasons). No other token store:
   not `MASTER.md`, `system.css`, `.taste-skill/` or `design-system/` folders.

Status colours use the dedicated token pairs from `references/tokens.md`:
- solid alerts and actions: `bg-destructive text-destructive-foreground`, same for `success`
  and `warning`;
- status pills and badges: `bg-success-subtle text-success-text`, `bg-warning-subtle
  text-warning-text`, `bg-destructive-subtle text-destructive-text`.

Raw palette utilities (`zinc-950`, `emerald-400`), inline hex and arbitrary colour values stay
out of product code.

## Product UI vs marketing UI

Classify every task first.

- **Product UI** (everything being built now): task tables and board, project lists, filter
  bars, dialogs, side sheets, settings, auth forms. Goal: density, legibility, keyboard speed,
  zero friction. Design authority: `impeccable` in Operate mode, inside this precedence
  order.
- **Marketing UI** (landing, pricing; none planned yet): the bold-aesthetic rules of
  `frontend-design` apply here. The marketing skills (design-taste-frontend,
  motionsites-web-builder, GSAP) are not installed; when a marketing page is requested, say so
  and ask before adding them.

## Routing

| Work | Skill |
|---|---|
| Layout, hierarchy, typography, colour use, critique, polish of a screen | `impeccable` (Operate mode) |
| Adding, composing or styling shadcn components; CLI; forms markup; icons | `shadcn` |
| Product UI patterns: tables, filters, sheets, density, destructive actions | [references/product-ui.md](references/product-ui.md) |
| Component structure, state layers, 4-state lifecycle, code splitting | [references/ui-engineering.md](references/ui-engineering.md) |
| Any animation, transition, hover/press feel, drag, gesture | `animate` |
| Reviewing or auditing existing motion (user-invoked) | `motion-audit` |
| Toasts | `ask-sonner` |
| Forms: react-hook-form, zod, server field errors, re-auth, show-once secrets | `forms` |
| API calls, session/refresh, tenant header, errors, idempotency, concurrency | `api-session` |
| React performance, re-renders, bundle size | `vercel-react-best-practices` |
| Accessibility and interface audit | `web-design-guidelines` (global) |
| Stress test with worst-case data, after each module | `break-ui` |
| Unit and component tests (Vitest, Testing Library, MSW) | `frontend-testing` |
| End-to-end tests (`@playwright/test`) | `playwright-e2e` |
| Security review of frontend code | `owasp-security` |
| Copywriting, anti-cliché checks; marketing aesthetics | `frontend-design` |
| Looking up a UX rule, palette or font pairing | `ui-ux-pro-max` (lookup only) |
| Comparing 2–3 throwaway directions before committing | `prototype` (global) |
| Turning the user's design corrections into durable rules (user-invoked) | `learn-taste` |
| Keeping code minimal | `ponytail` (global, always on) |

## Precedence (binding when skills disagree)

1. **Project tokens win.** The semantic CSS variables in the app (`bg-background`,
   `text-success-text`, `border-border`) override any palette, font or value a skill suggests.
2. **Product UI rules win in the app.** On app screens, `impeccable` Operate mode, `shadcn`
   and `references/product-ui.md` override marketing-taste rules (hero entrances, banned
   fonts, "nothing sticky", eyebrows, dramatic whitespace).
3. **Motion restraint.** In product UI, motion follows `animate`: CSS transitions first,
   Motion (`motion/react`) only for springs, exits and drag, per-element durations from its
   table. No GSAP in product UI.
4. **Performance veto.** `vercel-react-best-practices` has final say on component code, using
   its client-side rules (the Vite-scoped copy in this project).
5. **Accessibility gate.** WCAG 2.1 AA is non-negotiable: visible focus, keyboard reach,
   labels, contrast, reduced motion. `web-design-guidelines` audits it.

## House rules for this app

- **Typography:** one UI sans for everything (chosen and recorded in `DESIGN.md` during the
  design foundations module). Monospace only for task keys (`PROJ-104`), IDs and hashes.
  Numbers, dates and counts use `tabular-nums` in the UI sans.
- **Density:** table rows 36–40px, table text 13–14px. Click targets at least 32px on
  desktop, 44px under a coarse pointer. Form inputs 16px (prevents iOS zoom).
- **Colour:** restrained. Neutral surfaces; colour is spent on status, selection, focus and
  the primary action.
- **Destructive actions:** deleting a task is immediate with an undo toast. Deleting a project
  or workspace, or anything irreversible, uses a type-the-name confirmation dialog.
- **Components:** reuse what the project already has, then the shadcn registry. 21st.dev is
  for ideas only; nothing is installed from it.
- **Code size:** follow `ponytail`. A component over ~200 lines is split into subcomponents by
  composition; that is not a new abstraction. Wrappers, options and "for later" props are.
- **Board drag and drop:** dnd-kit, confirmed when the board module starts, with `animate`'s
  drag rules on top.
- **Scrollbars:** colours may follow the palette (`scrollbar-color`); scrolling behaviour is
  never changed.

## Running the shadcn CLI

Claude runs `npx shadcn@latest add <component>` itself and reviews the generated file before
using it. Two guards: never pass `--overwrite` without the user's approval (it replaces customised
files), and ask before adding any registry other than the default one.

## Before handing a module to the user

Every item checked:
- tokens only, no raw colours or arbitrary values that duplicate a token;
- loading, empty, error and success states all render;
- keyboard path works end to end; focus is visible; dialogs trap and restore focus;
- reduced motion respected;
- `break-ui` run with schema-based worst-case data;
- checks pass: typecheck (`npx tsc -p tsconfig.app.json --noEmit`), lint, tests;
- the screen viewed in the browser (Playwright MCP) in light and dark, at desktop width and
  320px.

Report what was built, which existing components were reused, files changed and what was
verified.
