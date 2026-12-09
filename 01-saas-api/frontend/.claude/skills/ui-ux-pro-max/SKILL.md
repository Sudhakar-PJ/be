---
name: ui-ux-pro-max
description: Lookup-only UX reference for the 01-saas-api frontend. Use to look up a specific UX guideline, accessibility outcome, chart type, icon, palette or font pairing from the ui-ux-pro-max database while building app screens. Not a source of design direction or tokens in this project.
---

# UI/UX Pro Max (lookup only in this project)

This project overrides the global `ui-ux-pro-max` skill. Its database is useful for looking things
up; its design-system generator is not used here, because the app's tokens live in its CSS file
and `frontend-orchestrator` owns direction.

## The search tool

The installed skill lives at `C:/Users/DMC/.agents/skills/ui-ux-pro-max/`. Run its script by
absolute path from the frontend folder:

```bash
python "C:/Users/DMC/.agents/skills/ui-ux-pro-max/scripts/search.py" "<query>" --domain <domain>
```

If `python` isn't found, try `py -3`. Full per-category rules (141 UX guidelines with rationale):
`C:/Users/DMC/.agents/skills/ui-ux-pro-max/references/quick-reference.md`, read on demand.

Useful lookups:

| Need | Command arguments |
|---|---|
| A UX or accessibility outcome | `"error summary validation" --domain ux` (one observable outcome per query) |
| Icon accessibility | `"icon button accessible label" --domain icons` |
| Chart choice for data | `"task throughput over time" --domain chart` |
| Font pairing ideas (design foundations module only) | `"neutral product ui sans" --domain typography` |
| Palette ideas (design foundations module only) | `"b2b productivity restrained" --domain color` |
| Stack-specific implementation | `"<topic>" --stack shadcn` or `--stack react` |

Build each query around one intent in 2–5 terms. Check the returned domain and top result fit
this product before using it; retry once with a narrower query, then say no verified match was
found.

## Limits in this project

- Use only `--domain` and `--stack` searches. Leave `--design-system`, `--persist`, `--tokens`,
  `--preview` and the design dials (`--variance`, `--motion`, `--density`) unused: they create a
  second source of truth (`design-system/.../MASTER.md`) that competes with the app's CSS tokens.
- Skip the `gsap` domain and `--motion` snippets: product UI motion follows the `animate` skill.
- Results are suggestions. Project tokens, `frontend-orchestrator`'s house rules and its
  precedence order win over anything the database returns (for example its 44px touch target
  applies under a coarse pointer; desktop targets are 32px minimum).
- Keep private project data out of queries.
