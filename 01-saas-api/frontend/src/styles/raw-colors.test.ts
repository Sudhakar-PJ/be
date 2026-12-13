import { describe, expect, it } from "vitest";

// Product code uses semantic tokens only (bg-primary, text-success-text, border-border).
// Raw palette utilities, hex values and arbitrary colours bypass light/dark and contrast.
const sources = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const RULES: [string, RegExp][] = [
  ["raw palette class", new RegExp(`\\b[a-z-]+-(?:${PALETTE})-\\d{2,3}\\b`)],
  [
    "black/white class",
    /\b(?:bg|text|border|ring|fill|stroke|outline|divide|decoration|from|via|to|shadow|accent|caret)-(?:black|white)\b/,
  ],
  ["arbitrary colour", /-\[(?:#|rgb|hsl|oklch)/],
  ["hex colour", /["'\s]#[0-9a-fA-F]{3,8}\b/],
];

describe("no raw colours in product code", () => {
  it.each(Object.keys(sources))("%s", (path) => {
    const text = sources[path] ?? "";
    const found = RULES.filter(([, re]) => re.test(text)).map(([name]) => name);
    expect(found).toEqual([]);
  });
});
