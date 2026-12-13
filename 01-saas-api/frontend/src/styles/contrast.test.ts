import { parse, wcagContrast } from "culori";
import { describe, expect, it } from "vitest";

import css from "../index.css?raw";

// The contrast gate: every foreground/background pair the UI relies on, in both modes.
// WCAG 2.1 AA: 4.5:1 for text, 3:1 for focus rings and other UI graphics.

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  if (start === -1) throw new Error(`No "${selector}" block in index.css`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const vars: Record<string, string> = {};
  for (const match of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name && value) vars[name] = value.trim();
  }
  return vars;
}

const TEXT_PAIRS: [string, string][] = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["muted-foreground", "background"],
  ["muted-foreground", "muted"],
  ["muted-foreground", "popover"],
  ["foreground", "accent"],
  ["primary", "background"],
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-accent-foreground", "sidebar-accent"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["muted-foreground", "sidebar"],
  ["muted-foreground", "sidebar-accent"],
  ["destructive", "background"],
  ["destructive", "popover"],
  ["destructive-foreground", "destructive"],
  ["success-foreground", "success"],
  ["warning-foreground", "warning"],
  ["success-text", "success-subtle"],
  ["warning-text", "warning-subtle"],
  ["destructive-text", "destructive-subtle"],
  ["info-text", "info-subtle"],
  // Verify-email banner: its body text and an error in its place.
  ["muted-foreground", "info-subtle"],
  ["destructive-text", "info-subtle"],
  ["success-text", "background"],
  ["warning-text", "background"],
  ["destructive-text", "background"],
  ["info-text", "background"],
];

const GRAPHIC_PAIRS: [string, string][] = [
  ["ring", "background"],
  ["primary", "border"], // status rail: filled step against an empty one
  ["success", "border"], // status rail: done steps against an empty one
  ["success", "background"],
  ["input", "background"], // field borders (WCAG 1.4.11)
  ["input", "popover"], // fields inside dialogs and sheets
];

const light = block(":root");
const modes = { light, dark: { ...light, ...block(".dark") } };

function ratio(vars: Record<string, string>, fg: string, bg: string) {
  const a = parse(vars[fg] ?? "");
  const b = parse(vars[bg] ?? "");
  if (!a || !b) throw new Error(`Unparseable token: --${fg} or --${bg}`);
  return wcagContrast(a, b);
}

describe.each(Object.entries(modes))("%s mode tokens", (_mode, vars) => {
  it.each(TEXT_PAIRS)("--%s on --%s reaches 4.5:1", (fg, bg) => {
    expect(ratio(vars, fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
  it.each(GRAPHIC_PAIRS)("--%s against --%s reaches 3:1", (fg, bg) => {
    expect(ratio(vars, fg, bg)).toBeGreaterThanOrEqual(3);
  });
});
