import { warnOnce } from "./warn";

// Turns a server-sent event stream from an LLM endpoint into the text it carries.
// `BrookClient.pipeFrom` loads this module on demand, so keep it free of imports
// that would grow that chunk. The public entry is ./stream.
//
// Event shapes, checked against the providers' documentation in December 2026:
//   https://html.spec.whatwg.org/multipage/server-sent-events.html
//   https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events
//   https://developers.openai.com/api/reference/resources/responses/streaming-events
//   https://platform.claude.com/docs/en/build-with-claude/streaming
//   https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol

/** One server-sent event. `json` is the parsed `data`, or `undefined` when it is not JSON. */
export interface StreamEvent {
  /** The `event:` field, when the event has one. */
  event?: string;
  data: string;
  json?: unknown;
}

type Provider = "openai" | "anthropic" | "ai-sdk";

/**
 * How to read the events:
 *   - `"openai"`: Chat Completions and Responses, and compatible servers
 *   - `"anthropic"`: Messages
 *   - `"ai-sdk"`: the AI SDK UI message stream
 *   - `"auto"`: whichever of these the first recognised event belongs to
 *   - a function: returns the text of an event, or nothing to skip it. It sees
 *     every event except `[DONE]`, including error events: throw to report one.
 */
export type StreamFormat = "auto" | Provider | ((event: StreamEvent) => string | null | undefined);

/** What the iterable throws when the provider reports an error or the response is not `ok`. */
export interface StreamError extends Error {
  /** The HTTP status of a response that is not `ok`. */
  status?: number;
  /** The provider's error type or code, e.g. `"overloaded_error"`. */
  type?: string;
}

export interface TextDeltasOptions {
  /** Default `"auto"`, which also passes through a body that is not server-sent events. */
  format?: StreamFormat;
  /** Ends the iteration and cancels the response. What was already read stays valid. */
  signal?: AbortSignal;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const AI_SDK_PART =
  /^(?:start|finish|abort|error|file|custom|message-metadata|(?:start|finish)-step|text-(?:start|delta|end)|(?:reasoning|tool|source|data)-.+)$/;

function providerOf(json: Json): Provider | null {
  if (Array.isArray(json.choices)) return "openai";
  const type = str(json.type);
  if (type.startsWith("response.")) return "openai";
  if (/^(?:message_(?:start|delta|stop)|content_block_(?:start|delta|stop))$/.test(type)) return "anthropic";
  return AI_SDK_PART.test(type) ? "ai-sdk" : null;
}

function textOf(provider: Provider, json: Json): string {
  if (provider === "openai") {
    // A refusal is the answer the user is meant to read, sent in its own field.
    if (json.type === "response.output_text.delta" || json.type === "response.refusal.delta") return str(json.delta);
    if (!Array.isArray(json.choices)) return "";
    // With `n` > 1 the choices arrive interleaved, one per chunk.
    const choice: unknown = json.choices.find((c) => isObject(c) && (c.index ?? 0) === 0);
    const delta = isObject(choice) ? choice.delta : undefined;
    return isObject(delta) ? str(delta.content) + str(delta.refusal) : "";
  }
  if (provider === "anthropic") {
    const { delta } = json;
    return json.type === "content_block_delta" && isObject(delta) && delta.type === "text_delta" ? str(delta.text) : "";
  }
  return json.type === "text-delta" ? str(json.delta) : "";
}

function streamError(message: string, extra: { status?: number; type?: string }): StreamError {
  return Object.assign(new Error(message), extra);
}

function errorOf({ event, data, json }: StreamEvent): StreamError | null {
  if (!isObject(json)) return event === "error" ? streamError(data.slice(0, 500), { type: "error" }) : null;
  let cause: unknown;
  if (json.type === "response.failed") cause = isObject(json.response) ? (json.response.error ?? {}) : {};
  else if (json.error) cause = json.error; // a wrapper around it, whatever its `type`
  else if (json.type === "error" || event === "error") cause = json;
  else return null;
  const e = isObject(cause) ? cause : { message: cause };
  const type = String((e.type !== "error" && e.type) || e.code || "error");
  return streamError(str(e.message) || str(e.errorText) || `the stream reported an error (${type})`, { type });
}

/** Sent to keep the connection open. Says nothing about the format. */
const isKeepAlive = (type: string) => type === "ping" || type === "keepalive";

/** The start of a server-sent event stream: a field, or a comment. */
const SSE_START = /^(?:data|event|id|retry)?:/;
const SSE_FIELDS = ["data:", "event:", "id:", "retry:"];

/**
 * An incremental decoder: text in, the text of its events out. The work is linear
 * in the input, because only a new chunk is ever scanned and an unfinished line is
 * joined once, when it ends.
 */
class EventDecoder {
  /** `[DONE]` arrived, or `error` is set. */
  ended = false;
  error: unknown;
  private provider: Provider | null;
  private readonly custom: ((event: StreamEvent) => string | null | undefined) | null;
  /** `auto` only: what the body is, `null` until enough of it has arrived. */
  private kind: "events" | "text" | null;
  private head = "";
  private headBlank = "";
  private line = "";
  private skipLf = false;
  private data = "";
  private event = "";
  private hasData = false;
  private unrecognised = false;

  constructor(private readonly format: StreamFormat) {
    this.custom = typeof format === "function" ? format : null;
    this.provider = typeof format === "function" || format === "auto" ? null : format;
    this.kind = format === "auto" ? null : "events";
  }

  push(chunk: string): string {
    if (this.kind === "text") return chunk;
    if (this.kind === "events") return this.scan(chunk);
    // A server may label a plain text stream `text/event-stream`. Hold the first
    // few characters until they tell the two apart.
    if (this.head === "") {
      const text = chunk.replace(/^[\r\n]+/, "");
      this.headBlank += chunk.slice(0, chunk.length - text.length);
      chunk = text;
    }
    this.head += chunk;
    if (SSE_FIELDS.some((field) => field.startsWith(this.head))) return "";
    return this.settle(SSE_START.test(this.head) ? "events" : "text");
  }

  /** The input is over. A last event with no blank line after it still counts. */
  end(): string {
    if (this.kind === "text" || this.ended) return "";
    if (this.kind === null) return this.settle("text");
    let out = this.line === "" ? "" : this.endLine(this.line);
    if (!this.ended) out += this.dispatch();
    if (!this.ended) this.finish();
    return out;
  }

  // Nothing at all to show, although there were events, would be a blank message
  // with no explanation. Report it instead.
  private finish(): void {
    this.ended = true;
    if (this.format === "auto" && this.provider === null && this.unrecognised) {
      this.error = new Error(
        "brookmd: none of the events in this stream has a known format, so there is no text to " +
          "show. Pass a `format` function to `textDeltas` from brookmd/stream to read them.",
      );
    }
  }

  private settle(kind: "events" | "text"): string {
    this.kind = kind;
    const held = this.headBlank + this.head;
    this.head = this.headBlank = "";
    return kind === "text" ? held : this.scan(held);
  }

  private scan(chunk: string): string {
    if (chunk === "") return "";
    let out = "";
    // A CR ends its line at once; the LF of a CRLF split across chunks is dropped here.
    let from = this.skipLf && chunk[0] === "\n" ? 1 : 0;
    this.skipLf = false;
    const eol = /\r\n|\r|\n/g;
    eol.lastIndex = from;
    for (let m = eol.exec(chunk); m !== null; m = eol.exec(chunk)) {
      const line = this.line + chunk.slice(from, m.index);
      this.line = "";
      from = eol.lastIndex;
      if (m[0] === "\r" && from === chunk.length) this.skipLf = true;
      out += this.endLine(line);
      if (this.ended) return out;
    }
    this.line += chunk.slice(from);
    return out;
  }

  private endLine(line: string): string {
    if (line === "") return this.dispatch();
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    if (field !== "data" && field !== "event") return ""; // a comment, `id`, `retry`
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value[0] === " ") value = value.slice(1);
    if (field === "event") this.event = value;
    else {
      this.data = this.hasData ? this.data + "\n" + value : value;
      this.hasData = true;
    }
    return "";
  }

  private dispatch(): string {
    const { data, event, hasData } = this;
    this.data = this.event = "";
    this.hasData = false;
    if (!hasData) return "";
    if (data.trim() === "[DONE]") {
      this.finish();
      return "";
    }
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      /* not JSON: a custom format may still want `data` */
    }
    const e: StreamEvent = event === "" ? { data, json } : { event, data, json };
    if (this.custom !== null) {
      try {
        return str(this.custom(e));
      } catch (error) {
        return this.fail(error);
      }
    }
    const error = errorOf(e);
    if (error !== null) return this.fail(error);
    const type = (isObject(json) && str(json.type)) || event;
    if (isKeepAlive(type)) return "";
    const provider = isObject(json) ? providerOf(json) : null;
    this.provider ??= provider;
    if (provider !== null && provider === this.provider) return textOf(provider, json as Json);
    this.unrecognised = true;
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      // The type only: the payload can hold a conversation.
      warnOnce(
        "stream-unknown-event",
        `brookmd: skipped a stream event of type ${JSON.stringify(type.slice(0, 40) || "message")}` +
          `${json === undefined ? ", which is not JSON" : ""}. Pass a \`format\` function to ` +
          "`textDeltas` from brookmd/stream to read it.",
      );
    }
    return "";
  }

  private fail(error: unknown): string {
    this.error = error;
    this.ended = true;
    return "";
  }
}

/** A `fetch` response, or its body. */
export type TextSource = Response | ReadableStream<Uint8Array>;

/**
 * Read `source` as text deltas. The result can be iterated once. `return()` takes
 * effect at once, even while a read is pending, which an async generator alone
 * would leave waiting for the next chunk.
 */
export function decodeTextDeltas(
  source: TextSource,
  { format = "auto", signal }: TextDeltasOptions = {},
): AsyncIterableIterator<string> {
  const body = "body" in source ? source.body : source;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let closed = false;

  function close(): void {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", close);
    // Rejects when the body already failed, or is locked by another reader.
    (reader ?? body)?.cancel().catch(() => {});
  }

  async function* read(): AsyncGenerator<string, void, undefined> {
    if (signal?.aborted) close();
    if (closed) return;
    signal?.addEventListener("abort", close, { once: true });
    try {
      if ("ok" in source && source.ok === false) {
        throw streamError(`brookmd: the response failed with status ${source.status}`, { status: source.status });
      }
      if (!body) return; // e.g. a 204
      reader = body.getReader();
      const utf8 = new TextDecoder();
      const events = new EventDecoder(format);
      for (let done = false; !done && !events.ended; ) {
        const chunk = await reader.read();
        if (closed) return;
        done = chunk.done;
        let text = events.push(chunk.done ? utf8.decode() : utf8.decode(chunk.value, { stream: true }));
        if (done) text += events.end();
        // The text before an error is shown before the error is reported.
        if (text !== "") yield text;
      }
      if (events.error !== undefined) throw events.error;
    } catch (error) {
      // An aborted `fetch` also fails the read. That is the end the caller asked for.
      if (!closed && !signal?.aborted) throw error;
    } finally {
      close();
      reader?.releaseLock();
    }
  }

  const chunks = read();
  return {
    next: () => chunks.next(),
    return() {
      close();
      return chunks.return();
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}
