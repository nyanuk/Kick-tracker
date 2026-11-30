// Injected at build time by scripts/build.mjs (Vite `define`). Falls back to
// 'dev' under vitest / ad-hoc tooling where no define is applied.
declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.length > 0 ? __APP_VERSION__ : 'dev';
