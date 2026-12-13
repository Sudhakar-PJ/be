/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API origin in production builds. Unset in dev: same origin, through the Vite proxy. */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
