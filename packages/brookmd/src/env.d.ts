// Ambient `process` declaration so the dev gate (see warn.ts) typechecks without
// pulling in @types/node (this package stays zero-dep and must typecheck in a
// DOM-only tsconfig). Types only, and it can still be absent at run time.
declare const process: { env: Record<string, string | undefined> };
