# Command guidance

## Workflow questions

Give advice without executing commands; the menu below is only for bare invocations. Consult the relevant command references for prerequisites and scope. If the user also asks for execution, follow that request.

## No-argument routing: the context-aware menu

Read this when the user invokes `/impeccable` with no argument. They are asking "what should I do?" Make the menu fit the project's state:

- No PRODUCT.md → lead with `init` (one line on why), and still show the rest.
- DESIGN.md missing while UI code exists → `document` (capture the visual system).
- A real surface that has never been critiqued → `critique <surface>`.
- A recent critique with open high-priority findings → `polish`.
- Recently changed files pointing at one surface (`git status`, `git diff --stat`) → scope `audit` or `polish` to those files, naming them.
- Otherwise group by intent (build new / improve what's there), tailored to the current surface.

Keep it to 2–3 pointed picks with the exact command to type. The menu stays the fallback; the recommendation is the lede.
