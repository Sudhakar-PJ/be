# Claude skills refactor for the frontend

Status: **approved by PJ: all decisions D1–D14 as recommended** (2026-12-09). **Written**
to `.claude/skills/` (19 skills: 14 working skills + 5 overrides of global skills), checked
for leftover Antigravity/tutor text, broken links, unknown skill names and cross-skill
conflicts.

Open items, to settle in the module where they come up:
- E2E email-link flows (verify email, reset password) need a way to read the token in tests:
  a test-only DB helper or a dev mail sink. The backend has neither.
- Check after scaffolding: openapi-fetch middleware order for the single retry; `pageInfo`
  field names in the generated schema; a few tw-animate-css utility details.
- `DESIGN.md` format (impeccable's YAML frontmatter or plain markdown), and whether
  `.impeccable/` is committed: decide in the design foundations module.
- Feel-check the 500 px/s flick threshold on a real phone.
- SSO stays blocked on the backend callback item (integration notes §7).

Source: the workspace `skills/` folder (Antigravity versions), audited in four groups
(design, motion, components/engineering, security/testing). Also audited: the global skills
in `~/.claude/skills/` that load in every Claude Code session.

Target: `01-saas-api/frontend/.claude/skills/`. Claude Code uses skills in this folder only
for work inside `frontend/`. Where one has the same name as a global skill, the frontend copy
wins there. Global skills are not touched.

---

## 1. What has to go from every skill (Antigravity leftovers)

- **The "Pedagogical Mandate" header** (tutor, `file:///mnt/recovery/...`, "NEVER write
  implementation files… PJ types it"). It sits at the top of about 45 of the skills audited.
  If it stays, the skills tell Claude to refuse the job.
- **The orchestrator's "Rule 1 CLI Protocol"** (§3: "AI never runs `shadcn add`"), and the
  Rule 1 wording inside `animate` (description, :21, :28, :200).
- **"Initial Response… respond only with…" stubs** at the top of 11 motion skills. They
  stop Claude from acting when a skill loads in the middle of a task.
- **Read-only rules that fight building:** `web-design-guidelines`
  ("never alter source files"), `api-security`:238, `improve-animations`:31,
  `find-animation-opportunities`:27. These stay only inside review/audit modes.
- **Paths:** 90 `.gemini/skills/impeccable/...` paths in impeccable; `skills/design-systems/...`
  repo paths; Codex-specific steps in image-to-code; `/mnt/user-data/outputs` and `/tmp` in
  webapp-testing.
- **Tools Claude Code doesn't have:** image generation (image-to-code, frontend-assets,
  impeccable's `generate-image`, motionsites media), and desktop-app browser tools in
  impeccable `generate`.
- **Other:** `ponytail` tutor/roadmap sections and backend examples; ponytail-review "Law 4"
  (holds back fixes); the motionsites ad block; coderabbit's `agy` sandbox file.

## 2. Proposed skill set (in `frontend/.claude/skills/`)

| Skill | Built from | Invoked by |
|---|---|---|
| `frontend-orchestrator` | orchestrator + its `ui-ux-pro-max.md` (renamed `product-ui.md`) and `ui-engineering.md` refs, plus 21st-ui-build "Design rules" and 21st-ui-review priorities | Claude (entry point for all UI work) |
| `impeccable` | impeccable, trimmed to product use: drop `live`, `generate`, `visualize`, native/iOS/Android, image paths; fix paths; **text playbooks only, no downloaded binary or hooks** | Claude |
| `shadcn` | shadcn, set to **Radix** base and Vite (no `"use client"`, no RSC); chat rules dropped | Claude |
| `vercel-react-best-practices` | same, scoped to a Vite SPA: SSR-only rules removed; `next/dynamic` → `React.lazy`, SWR → TanStack Query, nuqs → TanStack Router search params | Claude |
| `animate` | **one motion skill** replacing ~20: animate (core) + emil-design-eng + choreograph + gestures + animation-performance + useful parts of apple-design and mobile-native, as references. Recipes rewritten for shadcn/Radix (`data-state`, `--radix-*-transform-origin`, tw-animate-css) | Claude |
| `motion-audit` | review-animations + improve-animations + find-animation-opportunities + remove-animations, as modes sharing one `standards.md` | You only |
| `ask-sonner` | ask-sonner, mount point changed to the root route | Claude |
| `break-ui` | break-ui; worst-case limits come from the OpenAPI/zod schemas | Claude, after each module |
| `learn-taste` | learn-taste (turns your corrections into `DESIGN.md` rules) | You only |
| `owasp-security` | owasp-security, trimmed to web/JS/supply-chain + a new `references/spa.md` (see §4) | Claude |
| `playwright-e2e` | playwright-cli's test-generation/heal conventions for the committed `@playwright/test` suite, plus per-worker auth (see D11) | Claude |
| `api-session` | **new**, from `BACKEND_INTEGRATION_NOTES.md`: token in memory, single-flight + cross-tab refresh, forced-sign-out codes, tenant header, RFC 9457 errors, Idempotency-Key, If-Match conflicts, 429/503 backoff | Claude |
| `forms` | **new**: react-hook-form + zod + shadcn `Field`, mapping RFC 9457 `errors[]` onto fields, re-auth modal, show-once secrets | Claude |
| `frontend-testing` | **new**: Vitest + Testing Library + MSW typed from OpenAPI, QueryClient per test, refresh-race test, problem-details fixtures | Claude |

**Stubs that override harmful global skills inside `frontend/` (same name, a few lines):**
- `gsap-core`: "Not used in this app's product UI; use `animate`." (The global copy
  says "recommend GSAP for any React animation".)
- `emil-design-eng`: "Merged into `animate` here."
- `webapp-testing`: "Use the Playwright MCP / `playwright-e2e` here." (Python, `networkidle`,
  CSS selectors: all contradict the chosen approach.)
- `frontend-design`: a reconciled copy. Its bold "take aesthetic risks / hero first" rules apply only
  to marketing pages; its copywriting rules apply everywhere.
- `ui-ux-pro-max`: lookup only; never run `--design-system --persist` (it would create a
  second source of truth for tokens).

**Kept as they are (global, not copied):** `ponytail` (the global copy is the clean original),
`prototype` (global throwaway version), `web-design-guidelines` (global, pinned upstream).

**Not installed now:** design-taste-frontend, motionsites-web-builder, the GSAP skills
(all for a future landing page); design-systems (used once to pick a theme, then its values
go into the tokens); api-security (everything it checks is enforced by the backend).

**Dropped:** image-to-code, frontend-assets, motion-doctrine (video rules that claim to
override all motion guidance), ask-emil, animation-vocabulary, hyperframes, cut-the-curve,
animate-expo, threejs-*, 21st-ai / -registry / -design-sync / -cli-use (paid key, public
publishing, auto-installs into `components/ui/`), coderabbit-code-review (CLI not installed,
takes over every "review" request), senior-backend, the workspace `prototype`/`ponytail`/
`web-design-guidelines` rewrites.

## 3. Decisions (recommended answer first)

**D1. Skill set and stubs** as in §2.

**D2. shadcn base = Radix.** The newest shadcn defaults to Base UI, which replaces Sonner
with its own toast and breaks the `asChild`/Radix guidance most skills assume. Radix keeps
everything consistent.

**D3. Design authority for app screens:** impeccable's Operate mode, inside the
orchestrator's precedence. Marketing-taste rules (hero entrances, banned fonts, "nothing
sticky", eyebrows) apply only to marketing pages, which we're not building now.

**D4. Single source of design truth:** tokens in the app's CSS file (`@theme`/`:root`),
documented in `DESIGN.md`. Not `MASTER.md`, `system.css` or `.taste-skill/`.

**D5. Motion rules for product UI:**
- CSS transitions first; Motion (`motion/react`) only for springs, exit animations and
  drag. **No GSAP.**
- Durations per element (press 100–160ms, tooltip 125–200, dropdown 150–250, dialog ≤250,
  side sheet ≤250). Toasts keep Sonner's defaults. This replaces the single "150–250ms" range.
- Springs default to `bounce: 0`; 0.1–0.2 only when a drag is released.
- No animation on things used 100+ times a day or triggered by the keyboard. No animated
  tab/sidebar indicator. No staggered row entrances on data load.
- Hover in the app = color/opacity only (no scale, no lift on rows or cards).
- Reduced motion = gentler, not zero (keep fades, drop movement).
- `will-change` only after a visible problem.

**D6. Typography:** one UI sans; which one (e.g. Geist or Inter) is picked in the design
foundations module. Monospace only for task keys, IDs and hashes. Numbers and dates use
`tabular-nums` in the UI font.

**D7. Density:** table rows 36–40px, table text 13–14px, click targets ≥32px on desktop
and ≥44px on touch, form inputs 16px (stops iOS zoom). Sticky table headers on a solid
background (no glass/blur).

**D8. Destructive actions:** deleting a task = undo toast. Deleting a project or workspace,
or anything irreversible = type-to-confirm dialog.

**D9. Component sourcing order:** components already in the project → shadcn registry →
21st.dev only for ideas, never auto-installed.

**D10. Status colors:** the orchestrator's dedicated `*-subtle`/`*-text` token pairs win
over the `bg-warning/10` matrix in its own reference file. Raw palette classes stay banned.

**D11. Browser and E2E testing:**
- Claude checks its own work during development with the **Playwright MCP**, which is
  already available in this session (no extra install).
- The committed suite is TypeScript `@playwright/test`, following playwright-cli's
  conventions: role/label locators, no `networkidle`, no sleeps.
- **Each test worker logs in on its own through the API.** Sharing one saved login across
  workers replays the single-use refresh token, and the backend then revokes the session
  (`TOKEN_REUSE_DETECTED`).

**D12. Security additions** (new `owasp-security/references/spa.md`):
- No tokens in localStorage/sessionStorage. The playwright-cli examples show that pattern,
  so this file says so explicitly.
- Clear the query cache, in-memory token and tab-sync state on logout and forced sign-out.
- Return URLs: only same-origin paths (start with `/`, not `//`). Never assign a raw
  `?returnTo` to `location`.
- Strip tokens from email-link URLs (`history.replaceState`), add
  `Referrer-Policy: strict-origin-when-cross-origin`, and keep them out of error reports.
- Show-once secrets (backup codes, TOTP secret, `whsec_`, PATs): never in the query cache,
  logs or error tracker; cleared when the dialog closes.
- CSP for production builds only (Vite's dev server needs inline scripts).
  `frame-ancestors`, HSTS and `nosniff` must be sent by the host as headers, not `<meta>`.
- `VITE_*` variables are public: never put secrets in them.

**D13. Code size and style:** global ponytail (smallest change that works). Splitting a
component over ~200 lines into subcomponents is fine; new wrappers, options or "for later"
abstractions are not.

**D14. Task board drag and drop:** no skill covers it. Proposal: dnd-kit, decided when we
reach the board module, with `animate`'s drag rules applied on top.

## 4. Smaller conflicts already resolved in the rewrite (no decision needed)

- `client-swr-dedup` (vercel) → TanStack Query dedup.
- break-ui "values must be plausible" beats the orchestrator's "1,000-char titles, 10,000
  rows"; limits come from the schemas.
- Mono for every number (orchestrator ref) vs "mono for data labels is a tell"
  (frontend-design) → D6.
- impeccable contradicts itself on restrained colour and custom scrollbars → restrained;
  scrollbar colours only, never scrollbar behaviour.
- Pure-fade entrances flagged by review-animations but recommended by remove-animations →
  fine on frequent surfaces.
- Drag dismiss thresholds in two units (px/ms vs px/s) → one unit (px/s).
- Drawer curve not in the token set → add as a named token.
- design-systems catalog descriptions don't match the theme files → trust only the theme
  file that's picked.
- api-security cites ASVS 4.0.3; owasp-security requires 5.0 → 5.0.
- Several skills cite "motion 14.2+ hardware-accelerates x/y": **to be verified** against
  the Motion docs before it goes into `animate`.

## 5. After the decisions

1. Write the skills into `frontend/.claude/skills/`. Show each rewritten skill's diff
   against its source for review.
2. Check that Claude Code lists them, that the frontend copies override the globals, and
   that the right skill triggers for sample requests ("build the task table", "add a
   toast", "review the animations").
3. Then write the module-by-module build plan for the client app.
