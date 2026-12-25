"use client";

import { useState } from "react";
import { textDeltas } from "brookmd/stream";
import { Answer } from "./answer";

export function Chat() {
  const [text, setText] = useState("");
  const [streaming, setStreaming] = useState(false);

  async function ask() {
    setText("");
    setStreaming(true);
    try {
      const response = await fetch("/api/chat", { method: "POST" });
      for await (const delta of textDeltas(response)) setText((all) => all + delta);
    } catch (error) {
      setText((all) => `${all}\n\n**Request failed.** ${String(error)}`);
    } finally {
      setStreaming(false);
    }
  }

  return (
    <>
      <Answer text={text} streaming={streaming} />
      <button type="button" onClick={ask} disabled={streaming}>
        Ask
      </button>
    </>
  );
}
