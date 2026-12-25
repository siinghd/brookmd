"use client";

import { memo } from "react";
import { BrookMarkdown, chatDefaults, createUrlPolicy } from "brookmd/react";
import "brookmd/styles.css";

// Outside the component: a new function on every render makes every block render again.
// Images load only from your own origin, because an image URL written by a model can carry
// your user's data to someone else. List the origins you trust: { images: ["https://…"] }
const urlTransform = createUrlPolicy();

export interface MessageResponseProps {
  /** The whole message so far, as markdown. */
  children: string;
  className?: string;
  /** True while text is still arriving, false when the message is complete. */
  streaming: boolean;
}

export const MessageResponse = memo(function MessageResponse({
  children,
  className,
  streaming,
}: MessageResponseProps) {
  return (
    <BrookMarkdown
      content={children}
      streaming={streaming}
      config={chatDefaults}
      urlTransform={urlTransform}
      className={className}
    />
  );
});
