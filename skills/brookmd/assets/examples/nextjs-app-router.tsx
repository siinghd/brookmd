/**
 * Next.js App Router (verified on Next 16 with Turbopack).
 *
 * No `transpilePackages` and no asset/loader config: brookmd ships compiled ESM
 * and references its worker + .wasm with `new URL(asset, import.meta.url)`,
 * which Next resolves itself. The Vite `optimizeDeps` workaround does NOT apply.
 *
 * Two requirements:
 *   1. `"use client"` — `<BrookMarkdown>` uses hooks and spawns a Web Worker on
 *      mount. It is still SSR-safe (it renders an empty shell on the server),
 *      but it cannot be a Server Component. For saved messages in the server's HTML, pass a
 *      `<BrookMarkdownStatic>` from `brookmd/server/react` as its `fallback`.
 *   2. Open the stream in CLIENT code. A Server Component cannot pass a Response as a
 *      prop ("Only plain objects can be passed to Client Components"), and only React 19
 *      can pass a ReadableStream or an AsyncIterable.
 *      Pass a URL or the messages from the server and fetch on the client.
 *
 * `brookmd/styles.css` is global CSS — App Router can import it anywhere; the
 * Pages Router only allows it from `pages/_app`.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { BrookMarkdown, chatDefaults, createUrlPolicy } from "brookmd/react";
import { getDefaultPool } from "brookmd/client";
import type { Components } from "brookmd";

const COMPONENTS: Components = {};

// Images from this origin only, so that the model cannot send data out in an image URL.
// Give a `<BrookMarkdownStatic>` fallback the same policy, from `brookmd/server`.
const urlTransform = createUrlPolicy();

export default function Answer({ endpoint, prompt }: { endpoint: string; prompt: string }) {
  const [stream, setStream] = useState<Response | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    // Browser-only; safe here because effects never run on the server.
    getDefaultPool().warm();
  }, []);

  const start = useCallback(async () => {
    setError("");
    const response = await fetch(endpoint, { method: "POST", body: JSON.stringify({ prompt }) });
    // The whole Response, not its body: its type says whether it is an event stream.
    if (response.ok) setStream(response);
    // brookmd would render the body of a failed request as the answer.
    else setError(`The request failed with status ${response.status}.`);
  }, [endpoint, prompt]);

  useEffect(() => {
    void start();
  }, [start]);

  if (error) return <p role="alert">{error}</p>;

  return (
    <BrookMarkdown
      stream={stream}
      config={chatDefaults}
      components={COMPONENTS}
      urlTransform={urlTransform}
      className="brook-caret"
      stickToBottom
      onError={(err) => {
        // `fatal` marks a dead worker (view frozen); a transient death heals
        // invisibly via the client's `recovery` option and never lands here.
        setError(err.fatal ? "Rendering failed. Reload the page." : err.message);
      }}
    />
  );
}
