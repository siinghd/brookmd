import type { createReveal } from "./reveal";

/**
 * Load the `reveal` animation, or return null where it cannot run. The renderers
 * import only this, so an app that leaves the option off never downloads the rest.
 */
export function loadReveal(): Promise<typeof createReveal> | null {
  // No fallback on purpose: without the Custom Highlight API the text just appears.
  if (typeof Highlight === "undefined" || typeof CSS === "undefined" || !CSS.highlights) return null;
  return import("./reveal").then((m) => m.createReveal);
}
