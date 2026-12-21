# Motion plans

Written by the M16 part 2 motion audit (`motion-audit` skill, `audit` mode, standard
effort) on 2026-12-21 at commit `bafe361`. Each plan stands alone; values come from the
`animate` skill (`.claude/skills/animate/`). Implement them through the normal module
workflow: PJ reviews, PJ commits.

| # | Plan | Severity | Status |
|---|---|---|---|
| 001 | [Name the button's transition properties so the focus ring snaps](001-button-named-transitions.md) | HIGH | DONE |
| 002 | [Make the sidebar collapse instant](002-sidebar-instant-collapse.md) | HIGH | DONE |
| 003 | [Stop the route tabs' underline from cross-fading](003-route-tabs-instant-indicator.md) | MEDIUM | DONE |
| 004 | [Remove the transition from the MFA code boxes](004-otp-slots-no-transition.md) | MEDIUM | DONE |
| 005 | [Bring the side sheet and its backdrop to the sheet timing](005-sheet-timing.md) | LOW | DONE |
| 006 | [Close tooltips as fast as they open](006-tooltip-instant-close.md) | LOW | DONE |
| 007 | [Remove unused transitions from Badge and Tabs](007-badge-tabs-cleanup.md) | LOW | DONE |

## Execution order

001 → 002 → 003 → 004 → 005 → 006 → 007 (by leverage). All seven are small class edits and
can be done in one pass, then checked together: typecheck, lint, unit tests, the axe scan
(`e2e/a11y`), and the feel checks in each plan.

## Dependencies

None between plans; they touch different files. 007's "done when" (no `transition-all` in
`src/components/ui/`) holds only after 001 and 004 too.

## Cleared by the audit (no plan)

Dialogs and alert dialogs (100ms, `ease-out` token, centred); dropdown, popover and select
(trigger origin classes present, 100ms `ease-out`, faster than the 150–250ms band but
consistent with dialogs); table row hover, checkbox, input/textarea/select borders
(colour only, ≤150ms, ring not animated); board (drop 200ms token curve, none on keyboard
or reduced motion, column highlight colour-only 150ms); skeleton pulse and spinners
(loading state); Sonner defaults.

## Noted, not planned

- **Reduced motion is zero, not gentler** (`src/index.css:209-222`): a documented M16 part 1
  decision. The `animate` skill prefers keeping fades; revisit only if PJ asks.
- **A failed board move teleports the card back** (`animate/references/gestures.md` asks for
  a short return). Rare, and doing it needs Motion layout animation; skipped.
