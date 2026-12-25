"use client";
import { useEffect, useRef, useState } from "react";
import { smoothText, type SmoothOptions, type SmoothText } from "./stream";

/**
 * Show a growing string at an even pace instead of in bursts. Returns the `content`
 * and `streaming` props for `<BrookMarkdown>`:
 *
 *     <BrookMarkdown {...useSmoothText(message.text, { streaming: isStreaming })} />
 *
 * Text that is there on the first render shows at once, so a restored message is not
 * typed out again, and so does the rest when `streaming` becomes `false`. The pacing
 * options are read when the component mounts.
 */
export function useSmoothText(
  content: string | null | undefined,
  options: SmoothOptions & {
    /** `false` once the text is final, as on `<BrookMarkdown>`. */
    streaming?: boolean;
  } = {},
): { content: string; streaming: boolean | undefined } {
  const { streaming } = options;
  const text = content ?? "";
  const done = streaming === false;
  const [shown, setShown] = useState(text);
  const latest = useRef({ text, options });
  latest.current = { text, options };
  const smoother = useRef<SmoothText | null>(null);

  useEffect(() => {
    // On a remount (StrictMode, a reused subtree) carry on from the text so far.
    const { text: initial, options: pacing } = latest.current;
    setShown(initial);
    const s = smoothText((next) => setShown(next), { ...pacing, initial });
    smoother.current = s;
    return () => s.dispose();
  }, []);

  useEffect(() => {
    smoother.current?.update(text, { done });
  }, [text, done]);

  // Final or replaced text does not wait for the effect.
  return { content: done || !text.startsWith(shown) ? text : shown, streaming };
}
