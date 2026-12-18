# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Now:** reviewers and interviewers clicking through the app as a portfolio piece that shows
  senior full-stack engineering, plus PJ, who builds and uses it.
- **Later:** small software teams using it every day to track their work, as an alternative to
  Jira or Linear. Design for this daily use, so the app holds up for both audiences
  (confirmed 2026-12-12).
- Roles inside a workspace: OWNER, ADMIN, MEMBER, VIEWER. Inside a project: LEAD, CONTRIBUTOR,
  VIEWER.

## Product Purpose

Docket is a multi-tenant issue tracker. A team creates a workspace, invites people, organises work into
projects, and tracks tasks through a status workflow on a list and a board. Success: a team
member finds, updates and moves their work in seconds, and a workspace admin can trust that
data, access and history are correct.

## Positioning

The backend is built to enterprise standards that the UI can show truthfully: workspace
isolation enforced by the database itself (Postgres row-level security), a tamper-evident,
hash-chained audit log, optimistic concurrency (edits never overwrite silently), MFA and SSO
policies per workspace, scoped access tokens and signed webhooks. The product claim is
**trustworthy, correct work tracking**, not feature breadth.

## Operating Context

- Used in a desktop browser alongside email, docs, an editor and chat; must also work on a
  phone browser (320px and up).
- Daily rhythm: open the task list or board, filter to "my tasks", update status, comment,
  create tasks. Admins occasionally manage members, invitations, tokens, webhooks, trash and
  exports.
- Email links (verify email, reset password, invitations, task assignment) deep-link into the
  app.
- Light and dark mode carry equal weight: both are designed and shipped together, with no
  preferred first mode (confirmed 2026-12-12).

## Capabilities and Constraints

- **Workspaces:** create, switch, members and roles, invitations, transfer ownership.
- **Projects:** key of 2–10 uppercase letters or digits (`API`, `CORE1`), workspace or private
  visibility, a lead, archive, delete.
- **Tasks:** keys like `API-142`. Title up to 255 characters, description up to 10,000.
  - Status: Backlog, To do, In progress, In review, Done, Canceled.
  - Priority: Urgent, High, Medium, Low.
  - Type: Epic, Task, Bug, Subtask (epics have no parent; subtasks need one).
  - Also: assignee, due date, estimated hours, labels, comments with mentions, relations
    (blocks / blocked by, with cycle detection), custom fields (text, number, dropdown, date,
    multi-select), activity history.
- **Account:** sign up, email verification, password reset, TOTP MFA with backup codes,
  sessions and devices, security log, delete account.
- **Admin:** personal access tokens, webhooks with delivery log, trash with restore,
  workspace export.
- **Known backend gaps:** workspace security policies are read-only, custom field definitions
  can't be edited, there is no workspace audit-log endpoint, and the SSO callback isn't ready. The full list is in `BACKEND_GAPS.md`.

## Brand Commitments

- **Name:** Docket (chosen 2026-12-12; no trademark check done yet).

## Evidence on Hand

None yet: no customers, testimonials, logos or usage numbers. Every screen uses realistic
demo data, labelled as such where it isn't real. Never invent customers, metrics or claims.

## Product Principles

1. **Correct before clever.** Never lose or silently overwrite a user's work; show conflicts
   and let the user choose.
2. **Seconds to the task.** The common path (find my work, change its status) takes the
   fewest steps and works from the keyboard.
3. **Show the trust that's built in.** Security and history features are visible and plain,
   never hidden behind jargon.
4. **Familiar over novel.** Standard controls and patterns that Jira and Linear users already
   know; distinction lives in precision.

## Accessibility & Inclusion

WCAG 2.1 AA: visible focus, full keyboard use, labelled controls, 4.5:1 text contrast in light
and dark, reduced motion respected.
