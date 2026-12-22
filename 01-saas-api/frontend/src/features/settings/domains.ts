/** "Acme.com, acme.co.uk" → ["acme.com", "acme.co.uk"]: commas or spaces, each once. */
export function parseDomains(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}
