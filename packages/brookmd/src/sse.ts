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
//   https://ai.google.dev/api/generate-content

/** One server-sent event. `json` is the parsed `data`, or `undefined` when it is not JSON. */
export interface StreamEvent {
  /** The `event:` field, when the event has one. */
  event?: string;
  data: string;
  json?: unknown;
}

type Provider = "openai" | "anthropic" | "ai-sdk" | "gemini";

/**
 * How to read the events:
 *   - `"openai"`: Chat Completions and Responses, and compatible servers
 *   - `"anthropic"`: Messages
 *   - `"ai-sdk"`: the AI SDK UI message stream
 *   - `"gemini"`: `streamGenerateContent` with `alt=sse`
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
  if (AI_SDK_PART.test(type)) return "ai-sdk";
  return Array.isArray(json.candidates) || isObject(json.promptFeedback) || isObject(json.usageMetadata) ? "gemini" : null;
}

/** The first answer, when several were asked for. They arrive interleaved. */
const first = (answers: unknown): unknown =>
  Array.isArray(answers) ? answers.find((a) => isObject(a) && (a.index ?? 0) === 0) : undefined;

function streamError(message: string, extra: { status?: number; type?: string }): StreamError {
  return Object.assign(new Error(message), extra);
}

function errorOf({ event, data, json }: StreamEvent): StreamError | null {
  if (!isObject(json)) return event === "error" ? streamError(data.slice(0, 500), { type: "error" }) : null;
  let cause: unknown;
  if (json.type === "response.failed") cause = isObject(json.response) ? (json.response.error ?? {}) : {};
  else if (isObject(json.promptFeedback) && json.promptFeedback.blockReason) {
    const type = String(json.promptFeedback.blockReason);
    return streamError(`the prompt was blocked (${type})`, { type });
  } else if (json.error) cause = json.error; // a wrapper around it, whatever its `type`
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
  /** Text was returned. */
  private wrote = false;
  /** The next text starts a new block of the answer. */
  private gap = false;
  /** `ai-sdk` only: something other than text came since the last text block began. */
  private between = false;
  // For `finish`, to tell an answer without text from one that could not be read.
  private sawData = false;
  /** A line that no event stream has. */
  private junk = false;
  /** An event of no known format. */
  private unknown = false;
  /** Content that was understood, shown or not: text, reasoning, a tool call. */
  private known = false;
  /** Text in a shape that cannot be read. */
  private lost = false;

  constructor(format: StreamFormat) {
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

  // Nothing at all to show, although something came that could not be read, would be
  // a blank message with no explanation. Report it instead. An answer that is only a
  // tool call or reasoning is blank for a reason, and so is what a function skipped.
  private finish(): void {
    this.ended = true;
    if (!this.sawData) {
      if (this.junk) {
        this.error = new Error("brookmd: this response is not a server-sent event stream, so there is no text to show.");
      }
    } else if (this.custom === null && !this.wrote && (this.lost || (this.unknown && !this.known))) {
      this.error = new Error(
        "brookmd: none of the events in this stream has text in a known format, so there is nothing to " +
          "show. Pass a `format` function to `textDeltas` from brookmd/stream to read them.",
      );
    }
  }

  /**
   * The text of an event. Text blocks that something else separates, such as a tool
   * call, get a blank line between them: joined, "Let me check." and "# Result" would
   * not be a heading. Blocks that follow each other directly are joined as they are,
   * because a cited answer is split into blocks in the middle of its sentences.
   */
  private read(provider: Provider, json: Json): string {
    const type = str(json.type);
    if (provider === "openai") {
      // A refusal is the answer the user is meant to read, sent in its own field.
      if (type === "response.output_text.delta" || type === "response.refusal.delta") return this.text(json.delta);
      if (type === "response.output_item.added") {
        this.gap = true;
        if (isObject(json.item) && json.item.type !== "message") this.known = true;
      } else if (type === "response.content_part.added") this.gap = true; // cited text is not split here
      return this.readChoice(first(json.choices));
    }
    if (provider === "anthropic") {
      const { delta, content_block: block } = json;
      if (type === "content_block_start" && isObject(block) && block.type !== "text") this.gap = this.known = true;
      return type === "content_block_delta" && isObject(delta) && delta.type === "text_delta" ? this.text(delta.text) : "";
    }
    if (provider === "gemini") {
      const candidate = first(json.candidates);
      const content = isObject(candidate) ? candidate.content : undefined;
      let out = "";
      for (const part of isObject(content) && Array.isArray(content.parts) ? content.parts : []) {
        if (isObject(part) && part.text !== undefined && part.thought !== true) out += this.text(part.text);
        else this.gap = this.known = true; // a thought, a function call, code
      }
      return out;
    }
    if (type === "text-delta") return this.text(json.delta);
    if (type === "text-start") {
      this.gap ||= this.between;
      this.between = false;
    } else if (type === "start-step") this.between = true;
    else if (/^(?:file$|reasoning-|tool-|data-)/.test(type)) this.between = this.known = true;
    return "";
  }

  private readChoice(choice: unknown): string {
    if (!isObject(choice)) return "";
    const { delta, message } = choice;
    let out = "";
    if (isObject(delta)) {
      const { role: _, content, refusal, ...rest } = delta;
      if (Array.isArray(content)) {
        for (const part of content) {
          if (isObject(part) && part.type !== undefined && part.type !== "text") this.known = true;
          else out += this.text(isObject(part) ? part.text : part);
        }
      } else if (content != null) out = this.text(content);
      if (refusal != null) out += this.text(refusal);
      if (Object.values(rest).some((v) => v != null)) this.known = true;
    } else if (choice.text != null) out = this.text(choice.text); // the older Completions API
    // A whole message, not a delta. After deltas it would repeat them.
    else if (isObject(message) && message.content) this.lost = true;
    // A server that runs the tools itself carries on with the answer after them.
    if (choice.finish_reason === "tool_calls") this.gap = true;
    return out;
  }

  private text(value: unknown): string {
    if (typeof value !== "string") {
      this.lost = true;
      return "";
    }
    this.known = true;
    if (value === "") return "";
    const text = this.gap && this.wrote ? "\n\n" + value : value;
    this.gap = false;
    this.wrote = true;
    return text;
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
    if (field !== "data" && field !== "event") {
      if (field !== "" && field !== "id" && field !== "retry") this.junk = true; // else a comment, `id`, `retry`
      return "";
    }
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
    this.sawData = true;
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
    if (provider !== null && provider === this.provider) return this.read(provider, json as Json);
    this.unknown = true;
    try {
      if (process.env.NODE_ENV !== "production") {
        // The type only: the payload can hold a conversation.
        warnOnce(
          "stream-unknown-event",
          `brookmd: skipped a stream event of type ${JSON.stringify(type.slice(0, 40) || "message")}` +
            `${json === undefined ? ", which is not JSON" : ""}. Pass a \`format\` function to ` +
            "`textDeltas` from brookmd/stream to read it.",
        );
      }
    } catch {} // no `process`: see warn.ts
    return "";
  }

  private fail(error: unknown): string {
    this.error = error;
    this.ended = true;
    return "";
  }
}

/**
 * The iterator over `chunks`, for one reader. `close` must stop a pending read, which
 * `return()` on an async generator alone would wait for.
 */
export function singleUse(
  chunks: AsyncGenerator<string, void, undefined>,
  close: () => void,
): AsyncIterableIterator<string> {
  let pending = 0;
  let over = false;

  function warnReused(): void {
    try {
      if (process.env.NODE_ENV !== "production") {
        warnOnce(
          "stream-text-reused",
          over
            ? "brookmd: this text stream has already been read or closed, so there is nothing left in it. " +
                "It can be read once, like its response. Keep the text, or read a `response.clone()`."
            : "brookmd: two readers share one text stream, so each gets only a part of the text. " +
                "Give each its own, from `response.clone()`.",
        );
      }
    } catch {} // no `process`: see warn.ts
  }

  return {
    async next() {
      if (pending > 0 && !over) warnReused();
      pending++;
      try {
        const step = await chunks.next();
        if (step.done) over = true;
        return step;
      } catch (error) {
        over = true;
        throw error;
      } finally {
        pending--;
      }
    },
    return() {
      over = true;
      close();
      return chunks.return();
    },
    [Symbol.asyncIterator]() {
      if (over) warnReused();
      return this;
    },
  };
}

/** A `fetch` response, or its body. */
export type TextSource = Response | ReadableStream<Uint8Array>;

/**
 * Read `source` as text deltas. The result can be iterated once. `return()` takes
 * effect at once, even while a read is pending.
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

  return singleUse(read(), close);
}
