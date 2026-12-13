import { useSyncExternalStore } from "react";

export type ThemePreference = "light" | "dark" | "system";
export interface ThemeState {
  preference: ThemePreference;
  resolved: "light" | "dark";
}

// The preference is a display setting, not a secret, so localStorage is fine here.
const STORAGE_KEY = "docket-theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

const listeners = new Set<() => void>();
let state: ThemeState = { preference: "system", resolved: "light" };

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system"; // storage blocked (private mode, policy)
  }
}

function update(preference: ThemePreference) {
  const systemDark = window.matchMedia(DARK_QUERY).matches;
  const resolved = preference === "system" ? (systemDark ? "dark" : "light") : preference;
  document.documentElement.classList.toggle("dark", resolved === "dark");
  if (state.preference !== preference || state.resolved !== resolved) {
    state = { preference, resolved };
    for (const listener of listeners) listener();
  }
}

/** Call once before the first render, so the first paint is already in the right mode. */
export function initTheme() {
  update(readPreference());
  window.matchMedia(DARK_QUERY).addEventListener("change", () => {
    if (state.preference === "system") update("system");
  });
}

export function setThemePreference(preference: ThemePreference) {
  try {
    if (preference === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Not persisted; still applies for this page view.
  }
  update(preference);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTheme(): ThemeState {
  return useSyncExternalStore(subscribe, () => state);
}
