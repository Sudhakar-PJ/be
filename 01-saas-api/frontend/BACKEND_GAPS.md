# Backend gaps

Problems in the backend (`../backend`) found while building the frontend. Each entry says
which module found it, what's wrong, what the frontend does about it for now, and a suggested
fix.

**State on 2026-12-22: none open.** Every gap found in M0–M16 was fixed in the backend in
phase 2 (list and the frontend work each fix makes possible: "Phase 2: backend gaps" in
`NEXT_SESSION.md`).

Add new gaps here at the end of each module (and mention them in the module's hand-off),
under one of these headings. Delete an entry once the backend fixes it, and undo the frontend
workaround it names.

---

## Security and data exposure

## Wrong behaviour

## Missing features

## Request count and the rate limit

## Error codes and the API contract

---

**Not a gap, but easy to trip on:** `PATCH /tasks/{id}` *merges* `customFieldValues` into the
stored object (`custom_field_values || $new`). Send only changed keys, `null` to clear one.
