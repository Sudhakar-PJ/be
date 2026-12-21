# 004: Remove the transition from the MFA code boxes

- **Status**: DONE (2026-12-21, awaiting PJ review)
- **Commit**: bafe361
- **Severity**: MEDIUM
- **Category**: Purpose and frequency (keyboard-initiated motion); Performance (`transition-all`)
- **Estimated scope**: 1 file, one class token

## Problem

`src/components/ui/input-otp.tsx:55` (`InputOTPSlot`, used by
`src/features/auth/mfa-form.tsx`):

```
"relative flex size-10 pointer-coarse:size-11 items-center justify-center border-y border-r border-input font-mono text-base transition-all outline-none ... data-[active=true]:z-10 data-[active=true]:border-ring data-[active=true]:ring-3 data-[active=true]:ring-ring ..."
```

The active slot moves one box to the right with every digit typed. With `transition-all`,
the ring (`box-shadow`) and border fade out of one box and into the next over 150ms on each
keystroke. Typing is keyboard-initiated: `animate` step 1 says no animation, and
`transition-all` is on the "Never ship" list.

## Target

The active ring jumps to the next box with the keystroke. No transition on the slot.

## Conventions to follow

Matches plan 001 (focus rings never fade). The blinking caret
(`input-otp.tsx:63`, `animate-caret-blink`) stays: it's the standard text-caret cue, and
the global reduced-motion rule already stops it on its visible frame.

## Steps

1. `src/components/ui/input-otp.tsx:55`: delete ` transition-all`.

## Boundaries

- Only the slot class. Leave the caret, sizes and states alone.
- No new dependencies.
- If line 55 no longer contains `transition-all`, stop and report.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint`, `npx vitest run` pass.
- **Feel check**: on the MFA step (dev UI page or a faked API), type six digits quickly:
  the ring is always on the box you are about to type into, with no trailing fade.
- **Done when**: no `transition` class on `InputOTPSlot`.
