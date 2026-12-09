---
title: Deduplicate Global Event Listeners
impact: LOW
impactDescription: single listener for N components
tags: client, event-listeners, subscription, keyboard-shortcuts
---

## Deduplicate Global Event Listeners

When many components subscribe to the same global event (keyboard shortcuts, `resize`, `online`), register one listener at module level and fan out to subscribers.

**Incorrect (N instances = N listeners):**

```tsx
function useKeyboardShortcut(key: string, callback: () => void) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === key) callback()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [key, callback])
}
```

**Correct (N instances = 1 listener, added with the first subscriber and removed with the last):**

```tsx
const keyCallbacks = new Map<string, Set<() => void>>()

function onKeyDown(e: KeyboardEvent) {
  if (e.metaKey) keyCallbacks.get(e.key)?.forEach(cb => cb())
}

function subscribe(key: string, cb: () => void) {
  if (keyCallbacks.size === 0) window.addEventListener('keydown', onKeyDown)
  const set = keyCallbacks.get(key) ?? new Set()
  set.add(cb)
  keyCallbacks.set(key, set)
  return () => {
    set.delete(cb)
    if (set.size === 0) keyCallbacks.delete(key)
    if (keyCallbacks.size === 0) window.removeEventListener('keydown', onKeyDown)
  }
}

function useKeyboardShortcut(key: string, callback: () => void) {
  const latest = useRef(callback)
  latest.current = callback
  useEffect(() => subscribe(key, () => latest.current()), [key])
}
```

The ref keeps the subscription stable when the caller passes a new callback each render (see `advanced-use-latest`). For a global value components render from (online status, viewport size), use `useSyncExternalStore` with the same single-listener `subscribe`.
