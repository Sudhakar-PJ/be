// Where the API lives. Dev leaves VITE_API_URL unset, so calls stay same-origin and go through
// the Vite proxy: the SameSite=Strict refresh cookie only travels when app and API share a site.
export const API_BASE: string = import.meta.env.VITE_API_URL || window.location.origin;

export function apiUrl(path: string): string {
  return new URL(path, API_BASE).toString();
}
