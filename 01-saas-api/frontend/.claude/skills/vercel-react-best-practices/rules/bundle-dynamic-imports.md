---
title: Lazy-Load Heavy Components and Routes
impact: CRITICAL
impactDescription: directly affects TTI and LCP
tags: bundle, dynamic-import, code-splitting, react-lazy, routes
---

## Lazy-Load Heavy Components and Routes

Load large components and whole routes only when they are needed, with `React.lazy` + `import()` or the router's lazy routes. Each becomes its own chunk.

**Incorrect (the editor ships in the main chunk, ~300KB):**

```tsx
import { MonacoEditor } from './monaco-editor'

function CodePanel({ code }: { code: string }) {
  return <MonacoEditor value={code} />
}
```

**Correct (the editor loads on demand):**

```tsx
import { lazy, Suspense } from 'react'

const MonacoEditor = lazy(() =>
  import('./monaco-editor').then(m => ({ default: m.MonacoEditor }))
)

function CodePanel({ code }: { code: string }) {
  return (
    <Suspense fallback={<Skeleton className="h-64" />}>
      <MonacoEditor value={code} />
    </Suspense>
  )
}
```

`React.lazy` needs a default export, hence the `.then(m => ({ default: … }))` for named exports.

**Routes:** split by route rather than by hand. With TanStack Router file-based routing, put the component in a `*.lazy.tsx` file (`createLazyFileRoute`) or turn on `autoCodeSplitting` in the router plugin; the loader and search-param validation stay in the main route file so they run before the chunk arrives.

Reference: [React lazy](https://react.dev/reference/react/lazy), [TanStack Router code splitting](https://tanstack.com/router/latest/docs/framework/react/guide/code-splitting)
