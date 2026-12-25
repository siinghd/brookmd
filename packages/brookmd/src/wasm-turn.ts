// The WASM glue keeps ONE instance per page, and its async init() looks for an
// existing one only before it starts loading. Two that overlap therefore replace
// each other's instance, under any parser already made from the first, whose text
// is then lost without an error. So everything on the page's own thread that calls
// it does so here, one at a time. (A web worker has its own glue and one caller.)
let last: Promise<unknown> = Promise.resolve();

/** Run `load` once every earlier one has settled. */
export function inWasmTurn<T>(load: () => Promise<T>): Promise<T> {
  const run = last.then(load);
  last = run.catch(() => {}); // its caller handles it; the next one still runs
  return run;
}
