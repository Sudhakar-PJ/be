# UI polish

Small details that make an interface feel finished. Most aren't motion; they live here because they come up in the same pass.

| Problem | Solution |
| --- | --- |
| Numbers jitter or columns misalign when values change | `tabular-nums` (`font-variant-numeric: tabular-nums`) on counts, dates, durations and number columns |
| Old timestamps read "340 days ago" | Relative time for the last week, an absolute date after that |
| Count reads "1 members" | Pluralise with `Intl.PluralRules`; format numbers and dates with `Intl.NumberFormat` / `Intl.DateTimeFormat` |
| Avatar squished into an oval | `shrink-0` on the avatar |
| Large headings look loose | Slightly tighter tracking (around `-0.02em`) |
| Long text lines are hard to read | Cap prose at about 65ch (`max-w-[65ch]`) |
| Button feels unresponsive | `active:scale-[0.97]` with a 160ms `ease-out` transition |
| Dropdown feels sluggish | `ease-out` token, under 250ms |
| Popover grows from the wrong spot | Keep the Radix `transform-origin` class (dialogs stay centered) |
| Transition still feels off between two states | `filter: blur(2px)` during the swap |
| Gradient fade has a visible edge | An eased gradient: extra colour stops along an ease curve |
| Spinner or skeleton flashes on fast loads | Show loading UI only if the wait passes ~300ms; under that the flash reads as a glitch |

## Perceived speed

- A 180ms select feels more responsive than a 400ms one with the same content.
- Tooltips after the first open instantly, with no delay and no animation.
- `ease-out` at 200ms feels faster than a slow-start curve at 200ms, because the user sees movement immediately.

## Cohesion

Motion matches the product's personality. This app is a professional tool: crisp and fast, no bounce on UI chrome, motion that is felt rather than noticed. Sonner's toasts feel right because their slightly slower `ease` fits the toast's personality; that's why they keep their defaults while everything else stays crisp.

When items enter and leave a list, opacity has to work with the height change. There's no formula: adjust until it feels right, then look again the next day.
