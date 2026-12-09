---
name: webapp-testing
description: Overrides the global Python Playwright skill inside this frontend. Use when asked to test, screenshot or debug the frontend in a browser: points to the Playwright MCP and the `playwright-e2e` skill instead.
---

# Browser testing in this frontend

The global `webapp-testing` skill (Python Playwright scripts, `networkidle` waits, CSS
selectors) is not used here.

- **Checking your own work while building:** the Playwright MCP (`mcp__playwright__*`)
  against the Vite dev server on port 3000. Steps: the `playwright-e2e` skill, section 1.
- **The committed E2E suite:** TypeScript `@playwright/test` in `e2e/`, written and fixed
  with the `playwright-e2e` skill.
- **Unit and component tests:** the `frontend-testing` skill (Vitest + Testing Library + MSW).
