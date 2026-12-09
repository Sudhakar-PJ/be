---
name: owasp-security
description: Security for the React SPA frontend, built on OWASP Top 10:2025 and ASVS 5.0. Use when reviewing frontend code or a diff for security issues ("security review", "is this safe", "anything exploitable"), when writing code that handles tokens, sessions, redirects or return URLs, email-link tokens, show-once secrets, HTML from user data, postMessage, third-party scripts, security headers/CSP, env variables, or when adding or updating npm dependencies or CI.
---

# OWASP security for the frontend

Apply these rules while building, and follow the review workflow below when asked to review.
The backend (`01-saas-api/backend`) enforces authorization, validation, rate limits and
tenancy; this skill covers what the browser app and its supply chain must get right. Server-
side categories (SQL/OS injection, SSRF, password hashing, server session entropy, logging)
are the backend's; flag them only if frontend code clearly relies on them being absent.

**Reference files** (read the one the task needs):
- [`reference/spa.md`](reference/spa.md): **this app's rules**: token handling, sign-out
  clearing, return URLs, tokens in email links, show-once secrets, postMessage, CSP and
  headers for a Vite build, env variables, source maps, dependencies. Read it before writing
  any of those, and in every review.
- [`reference/review-checklist.md`](reference/review-checklist.md): coverage checklist for
  step 3 of a review.
- [`reference/javascript.md`](reference/javascript.md): JS/TS sinks (eval, raw HTML,
  prototype pollution, `location` assignment, postMessage).
- [`reference/config-and-supply-chain.md`](reference/config-and-supply-chain.md): security
  headers, lockfiles, typosquatting, install scripts, GitHub Actions, provenance.
- [`reference/owasp-report.md`](reference/owasp-report.md): Top 10:2025 and ASVS 5.0 in
  depth, with examples. About 600 lines: jump to the section you need.

The transport and session behaviour itself (refresh, error codes, headers) is specified in
the `api-session` skill; this skill says what must stay secret and why.

## Security Review Workflow

Copy this checklist into your response and tick it off as you go:

```
Security Review Progress:
- [ ] Step 1: Map entry points and trust boundaries
- [ ] Step 2: Load the references this code needs
- [ ] Step 3: Sweep for candidate issues
- [ ] Step 4: Triage every candidate
- [ ] Step 5: Report findings
```

**Step 1: Map entry points and trust boundaries.** In this SPA, attacker-influenced data
enters through: URL path, search params and hash (including email-link tokens and
`returnTo`); API responses carrying other users' content (task titles, descriptions,
comments, names, custom-field values, webhook delivery logs); `postMessage` events; values in
web storage; pasted or uploaded content; and third-party scripts. Note where the app trusts
the router, the API client middleware and the session manager to enforce things centrally.

**Step 2: Load the references this code needs.** Always `reference/spa.md`;
`javascript.md` for any DOM or URL sink; `config-and-supply-chain.md` if `package.json`, the
lockfile, Vite config, host headers or `.github/workflows` changed.

**Step 3: Sweep for candidate issues.** Walk `review-checklist.md` for the areas the code
touches. For each candidate, trace the path from an entry point in step 1 to the sink.

**Step 4: Triage every candidate** with the rubric below. Drop candidates that fail it, or
downgrade them to defense-in-depth. If reachability is unclear, go back to step 1 for that
input before deciding.

**Step 5: Report findings** in the format below, highest severity first.

## Before Reporting a Finding

A pattern match is not a vulnerability. Reporting unreachable or already-mitigated code buries
the real findings. Confirm all four:

1. **Is the input actually attacker-controlled?** Trace it to a real entry point: a URL
   parameter, an API field another user can write, a `postMessage`, a pasted value. A value
   that only comes from a constant, an enum, or the app's own config is not a source.
2. **Is the sink reachable with that input?** React escapes text children; a value rendered
   as `{title}` is not XSS. Check for router-level parsing, the API client's central
   handling, and zod schemas before flagging.
3. **What is the blast radius?** XSS here can read the in-memory access token and act as the
   user in every workspace they belong to: that crosses a trust boundary. A cosmetic glitch
   in the user's own view does not.
4. **Can the attacker perform every step?** If a step needs a capability the code doesn't
   show the attacker having (e.g. writing to another tenant's data), the finding is "Needs
   verification", not High.

Report severity by exploitability, not by pattern. State the concrete path (*this input
reaches this sink*) and say so when a finding is theoretical or defense-in-depth.

## Reporting Format

One block per finding, highest severity first:

```
[SEVERITY] Title (CWE-###, OWASP A##:2025)
Location:   path/to/file.tsx:LINE
Path:       <entry point> -> <intermediate hops> -> <sink>
Impact:     who can trigger it, what they get, which trust boundary it crosses
Fix:        the concrete change, with a code snippet when it isn't obvious
Confidence: Confirmed | Likely | Needs verification (say what you couldn't see)
```

| Severity | Meaning |
|---|---|
| Critical | Token theft or account takeover with no user interaction beyond visiting the app |
| High | Stored XSS from another user's content, open redirect leaking tokens, secrets in the bundle |
| Medium | Needs unusual preconditions, or impact limited to the attacker's own data |
| Low | Defense-in-depth gap with no demonstrated exploit path |
| Info | Hardening suggestion; say plainly that it is not a vulnerability |

If the review finds nothing exploitable, say so directly. A long list of Info items is what
makes real findings get ignored.

## OWASP Top 10:2025 in a browser app

Use these names and numbers; much material online still cites the 2021 list.

| # | Category | What it means in this SPA |
|---|---|---|
| A01 | Broken Access Control | The server decides; the UI only hides. Open redirects via `returnTo`. Never trust a role from the URL or storage |
| A02 | Security Misconfiguration | CSP and headers from the host; source maps; dev-only code in prod builds |
| A03 | Software Supply Chain Failures | Lockfile, `npm ci`, install scripts, typosquats, pinned Actions, SRI for any CDN script |
| A04 | Cryptographic Failures | No home-made crypto; `crypto.randomUUID()` / `getRandomValues` for idempotency keys and nonces, never `Math.random` |
| A05 | Injection | XSS through raw-HTML sinks, `href`/`src` with `javascript:`, `eval`-like APIs |
| A06 | Insecure Design | Show-once secrets leaking into caches; tokens in URLs; flows that skip the server's checks |
| A07 | Authentication Failures | Token storage, refresh handling, clearing on sign-out, re-auth flows |
| A08 | Software or Data Integrity Failures | Trusting data from storage or `postMessage` without validation |
| A09 | Security Logging and Alerting Failures | Tokens, secrets or PII sent to the console, analytics or the error tracker |
| A10 | Mishandling of Exceptional Conditions | Failing open on errors (showing data after a failed permission check), swallowed errors |

## ASVS 5.0 requirements that bind the frontend

ASVS 5.0 renumbered every chapter: **4.0 IDs do not map to 5.0**. Cite 5.0 IDs only.

- Context-appropriate output encoding for HTML, URLs and JS (1.2.1–1.2.3)
- No `eval()` or dynamic code execution (1.3.2)
- Permit paste and password managers in password fields; no composition rules (6.2.5, 6.2.7)
- No sensitive data in URLs or query strings (14.2.1)
- Authenticated data cleared from client storage when the session ends (14.3.1)
- Generic message to the user on unexpected errors; detail stays server-side (16.5.1)
- TLS on all traffic (12.1.1, 12.2.1): production API and app are `https` only

For anything deeper, see [`reference/owasp-report.md`](reference/owasp-report.md#owasp-asvs-500).

## Not covered here

The LLM and Agentic top-10 sections of the upstream skill were left out: this app has no AI
features. If one is added, read `skills/owasp-security/` at the repo root for those lists.
