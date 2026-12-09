# Finish reviewer

Brief for the fresh-eyes review at the end of a build (see [new-work.md](../new-work.md)
section 7). Pass this file's path to a general-purpose subagent with no conversation history,
or, when no subagent is available, step fully out of the build and run it yourself.

You review a finished screen. You edit nothing; the caller applies your fixes.

## Inputs

The original request; the user's confirmed answers; the source file paths; the capture paths
(desktop, 375px, 320px, light and dark, plus any interaction states captured); the direction
contract from the surface brief; the path of [craft-floor.md](../craft-floor.md).

Read only these inputs plus the craft floor. Batch reads; take the captures and the contract
first, then sample the source.

## Checks, in order

0. **Evidence.** Every required capture exists and is valid: no blank or black regions, no
   half-loaded state, content matching its name. Missing or invalid captures make the
   disposition `recapture`; review nothing else.
1. **Contract.** Walk the direction contract promise by promise: the first viewport matches
   FIRST VIEWPORT; every action STORY promises has a working element; the signature move named
   in OWN-WORLD is present.
2. **Truth.** Demo data is realistic and labelled where it isn't real; no invented claims; no
   placeholder copy or lorem ipsum.
3. **Floor.** Hold the captures against the craft floor's Refuse list and its checks. A banned
   element is a material fix.
4. **Product fit.** Tokens only; the four states present; keyboard path and visible focus;
   density, type and target sizes per `frontend-orchestrator`.

## Return

First line: `disposition: recapture`, `disposition: fix` or `disposition: ship`. `ship` only
when there are no material fixes.

Then three sections:
- `material_fixes`: ordered, most material first, each with file, line where possible, and the
  exact change;
- `minor`: small issues worth fixing in the same batch;
- `strengths`: what must survive the fixes.

When the caller returns after fixes, score only the listed fixes (resolved or not) unless the
new captures fail check 0.
