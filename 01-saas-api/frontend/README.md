# SaaS frontend

React + Vite single-page app for the 01-saas-api backend. Plan and module status:
[FRONTEND_PLAN.md](FRONTEND_PLAN.md). Backend behaviour the UI must handle:
[BACKEND_INTEGRATION_NOTES.md](BACKEND_INTEGRATION_NOTES.md).

## Run locally

1. Start the backend on port 4000 (`cd ../backend && npm run dev`).
2. `npm install`, then `npm run dev`, and open http://localhost:3000.

Vite proxies `/api` to `http://localhost:4000`, so the page and the API share an origin and
the `SameSite=Strict` refresh cookie works. Never point the app at the Railway URL from
localhost.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Dev server on port 3000 |
| `npm run build` | Typecheck, then production build into `dist/` |
| `npm run typecheck` | `tsc -b` over the app and the config files |
| `npm run lint` / `npm run format` | ESLint (type-aware) / Prettier |
| `npm test` | Unit and component tests (Vitest + Testing Library + MSW) |
| `npm run e2e` | Playwright end-to-end tests; the backend must be running. First time: `npx playwright install chromium` |
| `npm run gen:api` | Regenerate `src/lib/api/schema.d.ts` from the running backend's `/openapi.json` (set `API_URL` for another host). Commit the result |

## Generated files (committed, not edited by hand)

- `src/lib/api/schema.d.ts`: API types from `npm run gen:api`.
- `src/routeTree.gen.ts`: route tree, written by the TanStack Router plugin on `dev`/`build`.
- `src/components/ui/*`, `src/lib/utils.ts`: shadcn components, added with
  `npx shadcn@latest add <name>`. Prettier skips them so they stay diffable against upstream.
