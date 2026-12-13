import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// matchMedia is a browser boundary jsdom doesn't implement: stub it with a controllable query.
function stubSystemDark(initial: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    matches: initial,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  vi.stubGlobal("matchMedia", () => mql);
  return {
    set(dark: boolean) {
      mql.matches = dark;
      for (const fn of listeners) fn();
    },
  };
}

// The module keeps state, so each test imports a fresh copy.
async function loadTheme() {
  vi.resetModules();
  return import("./theme");
}

const isDark = () => document.documentElement.classList.contains("dark");

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("theme", () => {
  it("follows the system by default, including later changes", async () => {
    const system = stubSystemDark(true);
    const theme = await loadTheme();
    theme.initTheme();
    expect(isDark()).toBe(true);
    system.set(false);
    expect(isDark()).toBe(false);
  });

  it("keeps an explicit choice across reloads and ignores system changes", async () => {
    const system = stubSystemDark(false);
    let theme = await loadTheme();
    theme.initTheme();
    theme.setThemePreference("dark");
    expect(isDark()).toBe(true);

    theme = await loadTheme(); // reload
    theme.initTheme();
    expect(isDark()).toBe(true);
    system.set(false);
    expect(isDark()).toBe(true);
  });

  it("returning to system clears the stored choice", async () => {
    stubSystemDark(false);
    const theme = await loadTheme();
    theme.initTheme();
    theme.setThemePreference("dark");
    theme.setThemePreference("system");
    expect(localStorage.getItem("docket-theme")).toBeNull();
    expect(isDark()).toBe(false);
  });

  it("still applies the choice when storage is blocked", async () => {
    stubSystemDark(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const theme = await loadTheme();
    theme.initTheme();
    theme.setThemePreference("dark");
    expect(isDark()).toBe(true);
  });
});
