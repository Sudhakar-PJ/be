/** Non-empty lines, trimmed. */
export function optionLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** What's wrong with a dropdown's option list, in the API's limits; null when it's fine. */
export function optionsProblem(lines: string[]): string | null {
  return lines.length === 0
    ? "Add at least one option"
    : lines.length > 100
      ? "Use 100 options or fewer"
      : lines.some((line) => line.length > 100)
        ? "Keep each option to 100 characters"
        : new Set(lines.map((line) => line.toLowerCase())).size < lines.length
          ? "List each option once"
          : null;
}
