const MENTION_REGEX = /(?:^|[\s(])@([a-zA-Z0-9._-]+(?:@[a-zA-Z0-9.-]+)?)/g;

/**
 * Extracts deduplicated, lowercased @mention tokens (handles or emails) from text.
 * Ignores mid-word emails (e.g. "contact@acme.com") and strips trailing punctuation.
 */
export function extractMentionTokens(text: string | null | undefined): string[] {
  if (!text) {
    return [];
  }

  const tokens = new Set<string>();
  MENTION_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = MENTION_REGEX.exec(text)) !== null) {
    const raw = match[1];
    if (!raw) {
      continue;
    }

    const cleaned = raw.replace(/[.,;:!?)]+$/, "").toLowerCase();
    if (cleaned.length >= 2) {
      tokens.add(cleaned);
    }
  }

  return Array.from(tokens);
}
