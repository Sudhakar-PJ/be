# New visual work

Use this flow for a new surface or a replacement visual identity. PRODUCT.md owns product truth.
DESIGN.md owns durable visual decisions, and the CSS tokens are their source of truth (see
`frontend-orchestrator`). Complete [init.md](init.md) first when PRODUCT.md is missing; a
missing DESIGN.md does not route back to init.

In this app every surface is built in code: no comps, no generated images.

## 1. Decide what is already true

Read DESIGN.md, the tokens, representative code, components and assets.

- **Redesign:** preserve product truth, content, function, constraints, and explicit brand
  commitments; replace the old visual world rather than polishing it. The old look is evidence
  of what the subject is, not authority over what it becomes.
- **Established world:** inherit it. A missing DESIGN.md does not erase a coherent identity
  already in code; document that identity instead of inventing a replacement.
- **Incomplete brand:** preserve confirmed assets and recognizable traits, then expand the
  system with the user for this surface.
- **No visual authority** (the first design-foundations module): create the world with the
  user, below.

A section, component, feature, or state inside an established surface inherits that surface.
Never turn a local addition into a new identity exercise.

## 2. Ask what will change the work

Before implementation, ask the user through the structured question tool: two or three
related questions; a precise request needs only a compact confirmation. Skip settled facts,
not the confirmation: DESIGN.md settles the visual world, not this surface's purpose.

- **Operate** (all app screens): the task, the information, the important states, how often
  it is used, constraints.
- **Persuade** (marketing pages only): who must act, what they should believe, which real
  proof, content, or assets earn that belief.

Across modes, ask what success looks like, what must remain untouched, and what would make a
polished result feel wrong. Never ask for CSS values or canned aesthetic lanes.

## 3. Choose the right amount of invention

### Extend an existing surface

Inherit its world and composition. Resolve only the new purpose, content, hierarchy, states,
interaction, and how the addition joins the surrounding experience. No concept round, and no
DESIGN.md change unless the user approves a durable system change.

### Create a whole surface inside the established world

Keep the visual system fixed. Derive several materially different structures from the
content, task and user behaviour (navigation model, how work areas divide the screen, which
data leads, density). Present the strongest two or three to the user as short written options
of equal weight, each with its trade-off; the user picks one. When seeing them would decide it,
build them as throwaway variants with the `prototype` skill.

### Create the visual world (design foundations)

1. Name the product's mechanism in one sentence, the audience's real scene (who, where, under
   what light), and what the first surface must prove. Note the look this category always ships;
   it is the rut.
2. Draft two or three complete directions. In Operate mode a direction lends only type,
   palette, density and one signature move (see [mode-operate.md](mode-operate.md));
   navigation and controls stay standard shadcn components.
3. Present them to the user with their honest risks, plus the category standard played
   straight as a permanent quiet alternative. The user locks one.

## 4. Commit the world

- **Colour strategy:** Restrained for this app: tinted neutrals plus one accent, with colour
  spent on the state vocabulary (status, selection, focus, the primary action). Committed, Full
  palette and Drenched strategies belong to marketing surfaces.
- **Light or dark:** never a default. Write one sentence of physical scene and let it decide
  which mode is designed first; both ship.
- **Faces:** one well-tuned UI sans carries the whole app (system stacks and workhorse UI faces
  suit Operate). Monospace only for task keys, IDs and hashes. The marketing-face blocklist
  (Fraunces, Playfair, Space Grotesk, Plus Jakarta Sans and the rest) applies to display voices
  on marketing pages.
- **Calibration:** AI-generated interfaces cluster around a few looks: warm cream ground with a
  serif display and terracotta accent; near-black with one neon accent and glowing edges;
  editorial hairlines with italic serif and tracked mono labels; flat saturated ink with hard
  offset shadows. Where the brief leaves the aesthetic free, landing in one means the
  self-check failed.

## 5. Record the decision

Before code, record the chosen direction under `## Direction contract` in the surface brief, a
markdown file kept with the project docs (create it if missing; it is development-only and never
shipped). Six short blocks, about 150 words:
- THESIS: the one idea this surface owns and the category default it refuses;
- OWN-WORLD: palette and component language, recognisable with all content removed;
- STORY: what the user understands and does;
- FIRST VIEWPORT: what is where, at what scale, and where the primary action sits;
- FORM: the chosen structure and why it beat the others;
- FINISH: "unreviewed and undocumented is unfinished".

If a block reads like a mood, the direction is not decided yet. Never copy the contract into
source code, comments, DOM, data attributes or bundles.

On a new world, DESIGN.md is written at finish, from the built result (section 7). An ordinary
extension does not rewrite DESIGN.md.

For `shape`, return the selected direction to [shape.md](shape.md) and stop before
persistence or implementation.

## 6. Build with full commitment

Build the chosen direction, not a safer interpretation of it. The product supplies every fact;
the shadcn components supply the controls, restyled through tokens.

- **Prove, don't claim.** Show the product doing its job with realistic data (plausible values,
  units, names; labelled as demo data where it isn't real).
- **Author the content.** Real labels, real empty states, real error copy. Gradients, glass and
  generic icon tiles where content belongs are the gap wearing chrome.
- **Motion conveys state.** Follow the `animate` skill; no orchestrated page loads.

Preserve semantics, accessibility, performance, responsiveness, project conventions and
working behaviour.

## 7. Inspect and finish

1. **Capture.** View the surface in the browser (Playwright MCP) at desktop width and at 375px
   and 320px, in light and dark. Settle entrance motion first, so nothing is caught mid-animation.
   Open every capture and confirm it shows what it claims: no blank regions, no half-loaded state.
2. **Drive the states.** Every interaction and reachable state: open, closed, hover, focus,
   error, empty, overlong content. Check each for overlap and clipping.
3. **Critique** the render against the request, then walk the direction contract: the first
   viewport matches; every action STORY promises has a working element.
4. **Fix in one batch**, then confirm once. No per-tweak captures.
5. **Finish review.** Run [craft-floor.md](craft-floor.md) over the result with fresh eyes:
   delegate it to a general-purpose subagent with no conversation history, passing the request,
   the confirmed answers, the file paths, the capture paths, the direction contract and the
   paths of [degraded/finish-reviewer.md](degraded/finish-reviewer.md) and craft-floor.md. Act
   on its findings.
6. **Document.** On a new world or an approved system change, write or update DESIGN.md
   following [document.md](document.md) and [degraded/documenter.md](degraded/documenter.md).
   When DESIGN.md already exists, show it to the user and ask: refresh, overwrite or merge.

The final response opens with the result: one line saying the screen is ready and how to open
it (the dev server URL and route), then what was verified. Report what is left if anything is.
