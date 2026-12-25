"use client";

import type { ReactNode } from "react";
import { BrookMarkdown, chatDefaults, createUrlPolicy } from "brookmd/react";

// Images from this origin only: a model can be talked into an image URL that carries
// the conversation to another server. Outside the component, or every render would
// render every block again.
const urlTransform = createUrlPolicy();

/** One message. `streaming` defaults to false because history is finished. */
export function Answer({ text, streaming = false, fallback }: { text: string; streaming?: boolean; fallback?: ReactNode }) {
  return (
    <BrookMarkdown
      content={text}
      streaming={streaming}
      config={chatDefaults}
      urlTransform={urlTransform}
      fallback={fallback}
    />
  );
}
