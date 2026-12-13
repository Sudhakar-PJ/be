import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

/**
 * The single-use token from an emailed link (?token=...). It is read once into component
 * state, then removed from the address bar (a replace, so it isn't left in history either),
 * where it could otherwise be bookmarked, shared in a screenshot or synced across devices.
 * A reload after that has no token: the page asks for the link from the email again.
 */
export function useEmailLinkToken(fromUrl: string | undefined): string | undefined {
  const [token] = useState(fromUrl);
  const navigate = useNavigate();
  useEffect(() => {
    if (fromUrl === undefined) return;
    void navigate({ to: ".", search: {}, replace: true });
  }, [fromUrl, navigate]);
  return token;
}

/**
 * validateSearch for email-link pages: the token, if it looks like one. Always returns the key
 * (undefined when invalid): the router lays this over the raw URL params.
 */
export function tokenSearch(search: Record<string, unknown>): { token?: string | undefined } {
  const token = search.token;
  return {
    token: typeof token === "string" && token.length > 0 && token.length <= 512 ? token : undefined,
  };
}
