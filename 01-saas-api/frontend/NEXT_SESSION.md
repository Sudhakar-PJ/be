# Handoff for the next AI session (frontend)

Last updated 2026-12-13. Read this first, then `PROJECT-CONTEXT.md` (rules) and
`FRONTEND_PLAN.md` (modules and status). Machine-local memory from earlier sessions does not
exist on a new machine; everything it held is in this file.

## Where things stand

- The frontend is **Docket**, a React SPA built module by module from `FRONTEND_PLAN.md`.
- **M0–M8 approved by PJ. M9 (task detail) is built and awaiting PJ's review.** Its status
  paragraph in `FRONTEND_PLAN.md` says what it contains and how it was checked.
- **Next:** after PJ approves M9, start **M10 (board)**. Don't start M10 until PJ says so.
- PJ committed M0–M9 before switching machines. Run `git status` and `git log -3` to confirm.
- The backend (`../backend`) is done and live on Railway staging. Production waits until the
  frontend is finished (`DEPLOYMENT.md` at the repo root).

## What's left, and the two kinds of "admin"

The customer app still needs M10–M16: the board, workspace admin (M11–M14), account and
hardening. "Admin" means two different things in the plan. Don't mix them up:

| | Workspace admin (M11–M14) | Platform admin console |
|---|---|---|
| Who uses it | A customer's workspace OWNER or ADMIN | PJ and support staff |
| What they see | Only their own workspace | Every workspace and user |
| Separate frontend? | **No.** Pages in this app, shown only to owners and admins | **Yes.** A separate app (`apps/admin`) in the same repo, so customers never download admin code |
| New backend code? | **Mostly no.** The endpoints exist | **Yes, all of it.** None exists yet |

- **Workspace admin (M11–M14):** members, roles, invitations, custom fields, access tokens,
  webhooks, trash and export. Build these pages in this app on the existing endpoints. Known
  backend gaps, already in `FRONTEND_PLAN.md`: security policies can't be changed through the
  API (show them read-only in M12), custom field definitions can't be edited (only created
  and deleted), and there is no audit-log endpoint for workspace admins.
- **Platform admin console:** the backend comes first: items AB1–AB10 in `DEPLOYMENT.md`,
  which PJ types (rule 1 below). They are:
  - a platform-admin identity, separate from the workspace roles, with MFA required;
  - cross-workspace reads through narrow `SECURITY DEFINER` functions or a separate
    read-only role (the runtime role can't bypass row-level security, by design);
  - `/api/v1/admin/*` routes, with every admin action audited;
  - read views, operations views and support actions.

  The console itself is described under "Admin console" in `FRONTEND_PLAN.md`.
- **Order:** finish M10–M16 and get the customer app onto staging. Then the admin backend
  (AB1–AB10, ideally before production). Then the admin console app.

## Rules that apply to you

1. **Backend files:** never write or change anything in `01-saas-api/backend/`. Explain, and
   give snippets in chat for PJ to type. (One exception happened: `RESEND_BASE_URL`, at PJ's
   explicit request. It doesn't extend to anything else.)
2. **Frontend files:** you write the code, one module at a time. PJ reviews and approves each
   module before the next starts. End each module with a hand-off: what was built, the checks
   and their results, problems found, and backend gaps (added to `FRONTEND_PLAN.md`). Then
   ask for approval.
3. **Commits:** never commit unless PJ asks. PJ commits directly to `main` (no branches or
   PRs). A push to `main` redeploys staging once CI passes.
4. **Docs and skills:** you may edit the docs here and the skills in `.claude/skills/`. Write
   down lessons there as you go. The root `skills/` folder is for a different assistant
   (Antigravity): review it for logic only, and don't migrate it.
5. **Skills:** use the frontend skills in `.claude/skills/`. Start from
   `frontend-orchestrator`; it sends you to the others (impeccable, shadcn, forms,
   api-session, frontend-testing, playwright-e2e, break-ui, animate…) and settles conflicts
   between them.
6. **Shared databases:** ask before writing to Neon or sending email through Resend. Run
   anything that writes on the disposable local stack (below). The backend's
   `.env` (Neon, Upstash, Resend) holds secrets: never print its values.
7. **Dependencies:** pin a release at least a week old, and install with `--ignore-scripts`.
8. **Tokens:** never store a token in localStorage or sessionStorage.
9. **Processes:** stop only processes you started.

## Open items on PJ's side

- Type batch 1 of `BACKEND_RESPONSE_SCHEMAS.md` into the backend. Until it lands, responses
  are checked with temporary zod schemas in `src/lib/api/responses.ts`.
- The backend gaps listed in `FRONTEND_PLAN.md` (no sort on the task list, the FREE plan's
  60 requests a minute, links carrying only task IDs, and others). PJ decides when to address
  them.

## Daily commands (run from `01-saas-api/frontend`)

| What | Command |
|---|---|
| Install | `npm ci` |
| Dev server (needs the backend on :4000) | `npm run dev` → <http://localhost:3000> |
| Typecheck, lint, format | `npm run typecheck`, `npm run lint`, `npm run format:check` |
| Unit tests | `npx vitest run` |
| Build | `npm run build` |
| E2E on the disposable local stack | `npm run e2e:stack` (Docker: Postgres :5434, Redis :6380, API :4100, Vite :3100, mail catcher :4199) |
| Remove the stack's containers | `npm run e2e:stack:down` |

The local stack reads `../backend/.env.test` and `../backend/.env`. Both are git-ignored, so
they must be copied to a new machine by hand (see below). It never talks to Neon, Upstash or
Resend: the launcher refuses to start unless email goes to the local mail catcher.

## Gotchas learned so far (details in the skills)

- **Router search params:** validators must return every key, set to undefined when invalid.
  The router lays the validated params over the raw ones.
- **Tables:** with `table-layout: fixed`, leave hidden columns out of the DOM; don't hide
  them with CSS. Tests stub `matchMedia`, because jsdom answers for a 1024px window.
- **Playwright names:** accessible names match as substrings, so pass `exact: true` when one
  name is part of another. Spinners also have `role="status"`.
- **Concurrent edits:** save the merged form against the new version passed in directly.
  State set just before submitting isn't visible to that submit.
- **Rate limits:** the FREE plan allows 60 requests a minute per user. Screenshot scripts that
  reload a lot will hit it.
- **Route tree:** `routeTree.gen.ts` is regenerated by `vite build` or `npm run dev`. `npx tsr`
  fails on Node 26.
