import { useRef, type RefObject } from "react";
import type { BrookClient } from "./client";
import { useIsoLayoutEffect } from "./react-splice";
import type { Reveal } from "./reveal";
import { loadReveal } from "./reveal-load";

/** Run the `reveal` animation over the rendered root. See reveal.ts. */
export function useReveal(
  rootRef: RefObject<HTMLElement | null>,
  client: BrookClient,
  enabled: boolean,
): void {
  const reveal = useRef<Reveal | null>(null);
  useIsoLayoutEffect(() => {
    if (!enabled) return;
    let dead = false;
    loadReveal()?.then(
      (createReveal) => {
        if (dead) return;
        reveal.current = createReveal(client);
        reveal.current.sync(rootRef.current);
      },
      () => {}, // the file could not be loaded: text just appears
    );
    return () => {
      dead = true;
      reveal.current?.destroy();
      reveal.current = null;
    };
    // Per client: another one's document counts as already shown.
  }, [enabled, client, rootRef]);
  // After every commit, and before paint: the blocks' own layout effects have run
  // by now, so the DOM is up to date, and new text is never shown at full opacity.
  useIsoLayoutEffect(() => {
    reveal.current?.sync(rootRef.current);
  });
}
