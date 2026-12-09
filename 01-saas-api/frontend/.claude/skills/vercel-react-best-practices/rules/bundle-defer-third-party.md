---
title: Defer Non-Critical Third-Party Libraries
impact: MEDIUM
impactDescription: keeps them out of the initial bundle
tags: bundle, third-party, analytics, error-tracking, defer
---

## Defer Non-Critical Third-Party Libraries

Analytics, logging and error tracking don't block user interaction. Keep them out of the entry chunk and load them after the app has rendered.

**Incorrect (in the entry chunk, parsed before first render):**

```tsx
// main.tsx
import * as Sentry from '@sentry/react'

Sentry.init({ dsn: import.meta.env.VITE_SENTRY_DSN })
createRoot(root).render(<App />)
```

**Correct (loaded after first render, in its own chunk):**

```tsx
// main.tsx
createRoot(root).render(<App />)

requestIdleCallback(() => {
  void import('./lib/error-tracking').then(m => m.init())
})
```

Errors thrown before the tracker loads are lost; if early errors matter, buffer them in a tiny module and flush them on `init()`.

For third-party scripts added as `<script>` tags in `index.html`, see `rendering-script-defer-async`. Keep tokens out of anything sent to these services (see the `owasp-security` skill).
