import { expect } from "@playwright/test";

import { MAIL_CATCHER } from "./writes";

interface CaughtMessage {
  to: string;
  subject: string;
  text: string;
  template: string | null;
  receivedAt: string;
}

/**
 * The newest link to `path` (e.g. "/verify-email") in an email to `to`, as a path with its
 * query, ready for page.goto. A `path` ending in "/" matches links under it
 * ("/invitations/" for /invitations/<token>). Waits for the worker to send it.
 */
export async function emailedLink(to: string, path: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await fetch(`${MAIL_CATCHER}/messages?to=${encodeURIComponent(to)}`);
        const messages = (await res.json()) as CaughtMessage[];
        for (const message of messages) {
          const match = message.text.match(/https?:\/\/[^\s"'<>]+/g)?.find((url) => {
            const { pathname } = new URL(url);
            return path.endsWith("/") ? pathname.startsWith(path) : pathname === path;
          });
          if (match) {
            const url = new URL(match);
            link = `${url.pathname}${url.search}`;
            return true;
          }
        }
        return false;
      },
      { message: `an email to ${to} with a ${path} link`, timeout: 20_000 },
    )
    .toBe(true);
  if (!link) throw new Error(`No ${path} link for ${to}`);
  return link;
}
