# Plan template

Every audit plan follows this structure. Write it so someone with no context from the audit conversation can implement it exactly: never "use the easing discussed above"; inline the exact values (from the `animate` skill), file paths and code excerpts.

```markdown
# NNN: <Short imperative title>

- **Status**: TODO
- **Commit**: <`git rev-parse --short HEAD` when written>
- **Severity**: HIGH | MEDIUM | LOW
- **Category**: <audit category>
- **Estimated scope**: <n files, rough size>

## Problem

What is wrong, where, and why it matters to how the product feels. Cite every
location as `path/to/file.tsx:123` and quote the current code.

## Target

The exact end state, every value spelled out (token curve, duration, properties,
reduced-motion variant), as code.

## Conventions to follow

Where the tokens live, the class patterns already used, and one exemplar
`file:line` that already does this correctly.

## Steps

1. <One concrete edit per step: file, what changes, resulting code.>

## Boundaries

- Files and components out of scope.
- Motion properties only, unless a step says otherwise.
- No new dependencies.
- If the code no longer matches the excerpts (drift since the commit stamp), stop and report.

## Verification

- **Mechanical**: typecheck, lint, tests, with expected outcome.
- **Feel check**: trigger <interaction> and confirm <observable result>; play it at
  10% in the DevTools Animations panel; toggle `prefers-reduced-motion` in the Rendering
  panel and confirm movement drops while opacity feedback stays.
- **Done when**: <eye- or machine-checkable criteria>.
```

One plan per finding; two findings that share every file and the same fix pattern may merge.
