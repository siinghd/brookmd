/**
 * brookmd/stream: from a model's response to text you can render.
 *
 *   - `textDeltas(response)`: the text inside an LLM endpoint's event stream
 *
 * Framework-free and without side effects.
 */
import { decodeTextDeltas, type TextDeltasOptions, type TextSource } from "./sse";
import { warnOnce } from "./warn";

export type { StreamError, StreamEvent, StreamFormat, TextDeltasOptions } from "./sse";

// Written inline in JSX, `stream={textDeltas(response)}` runs on every render, and a
// new iterable each time would restart a response that can only be read once. The
// same source therefore gives the same iterable.
const decoded = new WeakMap<TextSource, AsyncIterableIterator<string>>();

/**
 * The text of a streaming LLM response, delta by delta, for `stream` or
 * `BrookClient.pipeFrom`. Reads the event streams of OpenAI, Anthropic, the AI SDK
 * and compatible servers, and any other through a `format` function.
 *
 * Reasoning, tool calls and other events are skipped. An error event, or a response
 * that is not `ok`, throws a {@link StreamError}.
 *
 * Safe to call during a render: the same `source` returns the same iterable, and the
 * options of the first call apply. Like the response, it can be read once.
 */
export function textDeltas(source: Response | ReadableStream<Uint8Array>, options?: TextDeltasOptions): AsyncIterable<string> {
  let deltas = decoded.get(source);
  if (deltas === undefined) {
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      if ("bodyUsed" in source && source.bodyUsed) {
        warnOnce(
          "text-deltas-body-used",
          "brookmd: the Response given to `textDeltas` has already been read, so there is no text " +
            "left in it. Pass a Response nothing else consumes, or `response.clone()`.",
        );
      }
    }
    deltas = decodeTextDeltas(source, options);
    decoded.set(source, deltas);
  }
  return deltas;
}
