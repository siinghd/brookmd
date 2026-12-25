"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { enhance, type Enhancer } from "./enhance";
import { warnOnce } from "./warn";

export interface EnhanceProps {
  /** Enhancers from `brookmd/enhance`. Create them once, outside the component. */
  with: readonly Enhancer[];
  children?: ReactNode;
}

const sameList = (a: readonly Enhancer[], b: readonly Enhancer[]): boolean =>
  a.length === b.length && a.every((e, i) => e === b[i]);

/**
 * Run `brookmd/enhance` over everything rendered inside. One is enough for a
 * whole thread: it picks up messages added later.
 *
 * ```tsx
 * const enhancers = [katexEnhancer(katex), mermaidEnhancer(() => import("mermaid"))];
 *
 * <Enhance with={enhancers}>{messages.map((m) => <Message key={m.id} {...m} />)}</Enhance>
 * ```
 *
 * The wrapper is `display: contents`, so it does not affect layout. A new array
 * holding the same enhancers is fine; new enhancers redo all the work.
 */
export function Enhance({ with: enhancers, children }: EnhanceProps) {
  const host = useRef<HTMLDivElement>(null);
  const active = useRef<{ list: readonly Enhancer[]; stop: () => void } | null>(null);
  const changesInARow = useRef(0);

  // Every commit, not `[enhancers]`: compared by content, so an inline array of
  // stable enhancers does not start over.
  useEffect(() => {
    const prev = active.current;
    if (prev && sameList(prev.list, enhancers)) {
      changesInARow.current = 0;
      return;
    }
    if (prev && ++changesInARow.current === 3) {
      try {
        if (process.env.NODE_ENV !== "production") {
          warnOnce(
            "enhance-unstable-with",
            "brookmd: <Enhance with={…}> got new enhancers on several renders in a row, so all math and " +
              "diagrams inside are redone each time. Create the enhancers once, outside the component.",
          );
        }
      } catch {} // no `process`: see warn.ts
    }
    prev?.stop();
    active.current = { list: enhancers, stop: enhance(host.current!, enhancers) };
  });

  useEffect(
    () => () => {
      active.current?.stop();
      active.current = null;
    },
    [],
  );

  return (
    <div ref={host} style={{ display: "contents" }}>
      {children}
    </div>
  );
}
