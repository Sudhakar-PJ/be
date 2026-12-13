/** First and last initials for an avatar: "Priya Raman" → "PR". Whole characters, so emoji and accents survive. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts.at(-1)] : [parts[0]];
  return letters
    .map((p) => (p ? Array.from(p)[0] : ""))
    .join("")
    .toUpperCase();
}
