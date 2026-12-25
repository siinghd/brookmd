// One-time dev warnings, shared by the renderers and the client.
//
// Every call MUST sit at its CALL SITE inside:
//
//   try {
//     if (process.env.NODE_ENV !== "production") {
//       warnOnce(id, `…message…`);
//     }
//   } catch {} // no `process`: see warn.ts
//
// - The literal member path `process.env.NODE_ENV`, because that is what bundlers
//   substitute. They leave `globalThis.process?.env` alone.
// - No `typeof process !== "undefined"` half. Vite substitutes NODE_ENV and leaves the
//   `typeof` in place, where it is false in a browser: nothing would print in dev.
// - The `try`, because without a bundler there may be no `process` at all, and the bare
//   read throws. A page that loads the files unbundled therefore gets no warnings.
// - At the call site, not in a helper that returns a boolean. The message has to be
//   inside the branch a bundler can fold away, or it ships in production.
//
// Keep app callbacks, and code whose errors matter, outside the `try`.
// web/delivery.smoke.mjs checks Vite's dev server and its production build.

const warned = new Set<string>();

/** Warn once per `id`. Callers own the production gate: see the contract above. */
export function warnOnce(id: string, message: string): boolean {
  if (warned.has(id)) return false;
  warned.add(id);
  // eslint-disable-next-line no-console
  console.warn(message);
  return true;
}

/** Test-only: clear the latch so a test can assert a warning fires. */
export function __resetWarnOnce(): void {
  warned.clear();
}
