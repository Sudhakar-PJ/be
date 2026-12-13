import { useSyncExternalStore } from "react";

/**
 * Whether a media query matches, read during render (so the first paint is already right) and
 * kept up to date. Phrase queries as max-width ("narrower than"): tests run as a wide desktop
 * where no media query matches.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => {
        mql.removeEventListener("change", onChange);
      };
    },
    () => window.matchMedia(query).matches,
  );
}
