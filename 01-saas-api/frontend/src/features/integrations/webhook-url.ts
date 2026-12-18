import type { WebhookEvent } from "@/lib/api/responses";

export const PUBLIC_URL =
  "Use a public address. Docket's servers can't reach localhost or addresses inside your network.";

const BLOCKED_NAMES = ["localhost", "metadata", "metadata.google.internal"];
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal"];

/** IPv4 private, loopback, link-local, CGNAT and "this network" ranges. */
function privateIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a = 0, b = 0] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function privateIpv6(host: string): boolean {
  if (!host.includes(":")) return false;
  return host === "::" || host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
}

/**
 * The checks people can fix before sending: a full https:// URL that isn't local. The API
 * also refuses private addresses, and checks again at delivery what a name resolves to; that
 * shows in the delivery log.
 */
export function webhookUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a full URL, like https://example.com/hooks/docket";
  }
  if (url.protocol !== "https:") return "Use an https:// address";
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (
    BLOCKED_NAMES.includes(host) ||
    BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    privateIpv4(host) ||
    privateIpv6(host)
  ) {
    return PUBLIC_URL;
  }
  return null;
}

/** A delivery the API refused to make because the name resolved to a private address. */
export function blockedAsPrivate(errorMessage: string | null): boolean {
  return !!errorMessage && /SSRF protection blocked/i.test(errorMessage);
}

export const EVENT_LABEL: Record<WebhookEvent, string> = {
  "*": "All events",
  "task.created": "Task created",
  "task.updated": "Task updated",
  "task.deleted": "Task deleted",
  "project.created": "Project created",
  "project.updated": "Project updated",
  "project.deleted": "Project deleted",
};

export function eventLabel(event: string): string {
  return event in EVENT_LABEL ? EVENT_LABEL[event as WebhookEvent] : event;
}
