/**
 * Minimal React usage: hand `<BrookMarkdown>` a stream and it owns everything
 * (client, worker, pipe, cleanup). `stream` accepts a `Response`, a
 * `ReadableStream<Uint8Array>`, or an `AsyncIterable<string>`.
 *
 * Setup once in your app entry:
 *   import "brookmd/styles.css";
 * With Vite 5 to 7, `optimizeDeps: { exclude: ["brookmd"] }` saves a download in dev.
 *
 * A `Response` of type `text/event-stream` (OpenAI, Anthropic, Gemini, AI SDK) is decoded.
 */
import { useEffect, useState } from "react";
import { BrookMarkdown, chatDefaults, createUrlPolicy } from "brookmd/react";
import { getDefaultPool } from "brookmd/client";

// Images from this origin only, so that the model cannot send data out in an image URL.
// At module scope: a new function on every render would render every block again.
const urlTransform = createUrlPolicy();

export function Answer({ prompt }: { prompt: string }) {
  const [stream, setStream] = useState<Response | null>(null);

  // Boot the worker + WASM before the first token so the first patch is not
  // waiting on WASM init. Cheap, idempotent, browser-only.
  useEffect(() => {
    getDefaultPool().warm();
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/chat", {
      method: "POST",
      body: JSON.stringify({ prompt }),
      signal: ac.signal,
    })
      .then((response) => {
        // brookmd renders the body it is given, an error page included.
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setStream(response);
      })
      .catch((e) => {
        if (!ac.signal.aborted) console.error(e); // show it to the reader in a real app
      });
    return () => ac.abort();
  }, [prompt]);

  // A new `stream` identity supersedes the previous one: the old pipe is
  // aborted, the parser is reset, the new stream is piped.
  // `null` renders an empty root.
  return (
    <BrookMarkdown
      stream={stream}
      config={chatDefaults}
      urlTransform={urlTransform}
      onError={(e) => console.error(e)}
    />
  );
}

/**
 * The same thing driven by an async generator of SSE deltas, which is the shape
 * most hand-rolled LLM clients produce.
 */
export function AnswerFromDeltas({ deltas }: { deltas: AsyncIterable<string> }) {
  return <BrookMarkdown stream={deltas} config={chatDefaults} urlTransform={urlTransform} />;
}
