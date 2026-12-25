"use client";

import type { ReactNode } from "react";
import { BrookMarkdown, chatDefaults } from "brookmd/react";

/** One message. `streaming` defaults to false because history is finished. */
export function Answer({ text, streaming = false, fallback }: { text: string; streaming?: boolean; fallback?: ReactNode }) {
  return <BrookMarkdown content={text} streaming={streaming} config={chatDefaults} fallback={fallback} />;
}
