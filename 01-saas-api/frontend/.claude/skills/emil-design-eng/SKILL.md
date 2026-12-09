---
name: emil-design-eng
description: Emil Kowalski's design-engineering guidance for this frontend lives in the animate skill. Use when his philosophy or its details come up - press and hover states, popover origins, tooltip timing, springs, clip-path techniques, drag feel, Sonner-style polish, or "make this feel better".
---

# Emil Kowalski's design engineering in this app

In this frontend, this guidance is merged into project skills tuned to this app's stack (shadcn on Radix, Tailwind v4, Motion) and its crisp B2B product UI:

- **Building or changing motion and interaction polish:** use the `animate` skill. Its references cover recipes (press, popovers, tooltips, dialogs, sheets, drawers, toasts, accordions), choreography, gestures and drag, performance, and small UI polish details (`references/ui-polish.md`).
- **Reviewing, auditing, finding or removing existing motion:** the user runs `/motion-audit` with `review`, `audit`, `find` or `remove`.

Where the general philosophy and this app's rules differ (for example spring bounce, hover scale, animated tab indicators), the `animate` skill's rules apply here.
