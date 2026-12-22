# Backend gaps

Problems in the backend (`../backend`) found while building the frontend. Each entry says
which module found it, what's wrong, what the frontend does about it for now, and a suggested
fix.

**State on 2026-12-22 (evening):** every gap found so far is fixed, including the dozen found
by the phase 2 follow-ups (fixed the same day by four parallel agents; list in
`NEXT_SESSION.md`). One open item below needs a product decision, not a fix.

Add new gaps here at the end of each module (and mention them in the module's hand-off),
under one of these headings. Delete an entry once the backend fixes it, and undo the frontend
workaround it names.

---

## Security and data exposure

## Wrong behaviour

## Missing features

- **SSO has no domain discovery** (auth): sign-in is per provider (Google, Microsoft), so
  "enter your work email and we'll find your company's sign-in" isn't possible, and
  `ssoRequired`/`allowedSsoDomains` act only after sign-in (`/blocked`). Needs PJ's decision
  first: which email domains map to which provider, set by whom (workspace owners, or
  platform admins in the admin console).

## Request count and the rate limit

## Error codes and the API contract

---

**Not a gap, but easy to trip on:** `PATCH /tasks/{id}` *merges* `customFieldValues` into the
stored object (`custom_field_values || $new`). Send only changed keys, `null` to clear one.
