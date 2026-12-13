/** The key a project name suggests: initials of up to four words, else the word's start. */
export function suggestKey(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const [first] = words;
  if (!first) return "";
  if (words.length === 1) return first.slice(0, 4);
  const initials = words
    .slice(0, 4)
    .map((w) => w[0])
    .join("");
  return initials.length >= 2 ? initials : first.slice(0, 4);
}

export const PROJECT_KEY_PATTERN = /^[A-Z0-9]{2,10}$/;
