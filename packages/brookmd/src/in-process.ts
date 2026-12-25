import { BrookPool } from "./client";
import { createInProcessWorker } from "./in-process-worker";

export { createInProcessWorker };

/**
 * A pool that parses on the current thread instead of in a Web Worker. Pass it to
 * a client: `new BrookClient({ pool: createInProcessPool() })`.
 *
 * brookmd already does this by itself where there is no `Worker` (component
 * tests). Ask for it when a Content-Security-Policy allows no worker, or when a
 * test should not depend on one. Share one pool between clients.
 */
export function createInProcessPool(): BrookPool {
  // One: there is no second thread to spread streams over.
  return new BrookPool(createInProcessWorker, 1);
}
