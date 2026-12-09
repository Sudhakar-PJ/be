---
title: Avoid Barrel Files in App Code
impact: HIGH
impactDescription: slower dev server and HMR, accidental large chunks
tags: bundle, imports, tree-shaking, barrel-files, vite
---

## Avoid Barrel Files in App Code

**Barrel files** are `index.ts` files that re-export a folder (`export * from './button'`). In app code, import from the file that defines the thing.

**Why it matters in Vite:**

- **Dev:** Vite serves app source as native ES modules, one request per file. Importing one name from a barrel makes the browser fetch and evaluate every module the barrel re-exports, which slows page loads and HMR as the app grows.
- **Build:** Rollup tree-shakes unused exports, but a re-exported module with side effects (top-level code, CSS imports) is kept, and a barrel that mixes a lazy route's code with shared code can pull that code into a shared chunk.

**Incorrect (one import drags in the whole folder):**

```ts
// src/features/tasks/index.ts
export * from './task-table'
export * from './task-board'      // heavy: drag-and-drop
export * from './task-detail'

// elsewhere
import { TaskTable } from '@/features/tasks'
```

**Correct:**

```ts
import { TaskTable } from '@/features/tasks/task-table'
```

**Libraries** (`lucide-react`, `date-fns`, Radix): import them normally. Vite pre-bundles dependencies with esbuild in dev, and they are ESM, so the production build tree-shakes them. Reach for deep imports only if a bundle analysis (`rollup-plugin-visualizer`) shows a library adding far more than you use.

> **TypeScript warning:** some libraries (notably `lucide-react`) ship no types for deep import paths, which gives an implicit `any` under `strict`. Check before using one.
