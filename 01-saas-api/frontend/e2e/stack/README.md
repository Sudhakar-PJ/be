# E2E stack

A disposable copy of the backend for end-to-end tests, so journeys can create accounts and
open emailed links without touching the dev database (Neon) or sending real mail.

| Piece | Where | Notes |
|---|---|---|
| Postgres 18 | Docker, `127.0.0.1:5434`, db `docket_e2e` | tmpfs: empty after `e2e:stack:down` |
| Redis 7 | Docker, `127.0.0.1:6380` | no persistence |
| Mail catcher | `127.0.0.1:4199` (`mail-catcher.mjs`) | speaks Resend's send-email API, keeps mail in memory |
| API + worker | `:4100`, metrics `:9200`/`:9201` | the backend's own code, run with `tsx` |
| Vite | `:3100`, proxying `/api` to `:4100` | runs next to your `npm run dev` on `:3000` |

```sh
npm run e2e:stack          # starts everything, runs all journeys, stops the processes
npm run e2e:stack:down     # removes the containers (and so the data)
```

- Needs the Docker daemon running and `npm ci` done in `01-saas-api/backend`.
- The backend runs with `backend/.env.test` (JWT keys and the like), overridden by
  `run.mjs` for the database, Redis, ports and mail. `run.mjs` refuses to start if a key from
  `backend/.env` isn't overridden, so nothing from the dev setup leaks in.
- Logs: `e2e/stack/.logs/{api,worker,web,mail}.log`.
- Tests read mail with `emailedLink(address, "/verify-email")` from `e2e/support/mail.ts`.
- Containers stay up between runs; accounts use unique addresses, so leftovers don't matter.

## How mail reaches the catcher: `RESEND_BASE_URL`

The backend's `RESEND_BASE_URL` setting (`backend/src/config/env.ts`) sends the Resend
transport's requests to another address. `run.mjs` sets it to the mail catcher, together with
`EMAIL_PROVIDER=resend` and a fake API key, so the real sending code runs and nothing reaches
Resend. Production refuses the setting (`tests/unit/email-transport.test.ts`). `run.mjs` still
refuses to start if a backend checkout lacks it.

## Rate limits

The backend allows 20 credential requests a minute per client IP, and every journey runs on
this machine. On the local stack, `e2e/support/test.ts` gives each test, and each setup
account, its own `X-Forwarded-For` IP. The backend trusts one proxy hop and the Vite proxy adds
none, so it reads that IP. Specs import `test` and `expect` from there.
