// The workspace to open from Home. Only an ID, which is not a secret; it is checked against
// the user's current workspaces before use, so a stale one (left, removed, another user on
// this browser) is simply ignored.
const KEY = "docket:last-workspace";

export function readLastWorkspace(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function rememberWorkspace(id: string) {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Storage blocked: Home falls back to the first workspace.
  }
}

export function forgetLastWorkspace(id: string) {
  if (readLastWorkspace() === id) {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // ignore
    }
  }
}
