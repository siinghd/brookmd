import { test, expect, describe, beforeEach, afterEach, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { smoothStream, smoothText, textDeltas, type SmoothClock, type StreamError, type StreamFormat } from "../src/stream";
import { __resetWarnOnce } from "../src/warn";

const enc = new TextEncoder();
const TEXT = "Héllo 👍 wörld\n\n- a: b";

const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
const named = (...events: { type: string }[]) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const chat = (delta: object, extra: object = {}) => ({
  id: "chatcmpl-123", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }], ...extra,
});

// The documented shape of each format, with the events around the text. All say TEXT.
const FIXTURES: Record<string, { format: StreamFormat; body: string }> = {
  "openai chat completions": {
    format: "openai",
    body: sse(
      { id: "x", object: "chat.completion.chunk", choices: [], prompt_filter_results: [] },
      chat({ role: "assistant", content: "" }),
      chat({ reasoning_content: "hidden" }),
      chat({ content: "Héllo 👍" }),
      chat({ tool_calls: [{ index: 0, function: { arguments: "{}" } }] }),
      { object: "chat.completion.chunk", choices: [{ index: 1, delta: { content: "other choice" } }] },
      chat({ content: " wörld\n\n- a: b" }),
      { id: "x", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { id: "x", choices: [], usage: { total_tokens: 3 } },
      "[DONE]",
    ),
  },
  "openai responses": {
    format: "openai",
    body: named(
      { type: "response.created", response: { id: "r", error: null } } as never,
      { type: "response.reasoning_summary_text.delta", delta: "hidden" } as never,
      { type: "response.output_text.delta", item_id: "m", delta: "Héllo 👍" } as never,
      { type: "response.output_text.delta", item_id: "m", delta: " wörld\n\n- a: b" } as never,
      { type: "response.output_text.done", text: TEXT } as never,
      { type: "response.completed", response: { id: "r" } } as never,
    ),
  },
  anthropic: {
    format: "anthropic",
    body: named(
      { type: "message_start", message: { content: [] } } as never,
      { type: "ping" },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } } as never,
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hidden" } } as never,
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "x" } } as never,
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Héllo 👍" } } as never,
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{" } } as never,
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " wörld\n\n- a: b" } } as never,
      { type: "message_delta", delta: { stop_reason: "end_turn" } } as never,
      { type: "message_stop" },
    ),
  },
  "ai-sdk": {
    format: "ai-sdk",
    body: sse(
      { type: "start", messageId: "m" },
      { type: "reasoning-delta", id: "r", delta: "hidden" },
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "Héllo 👍" },
      { type: "tool-input-delta", toolCallId: "c", inputTextDelta: "hidden" },
      { type: "data-weather", data: { delta: "hidden" } },
      { type: "text-delta", id: "t", delta: " wörld\n\n- a: b" },
      { type: "text-end", id: "t" },
      { type: "finish" },
      "[DONE]",
    ),
  },
};

FIXTURES.gemini = {
  format: "gemini",
  body: sse(
    { candidates: [{ content: { role: "model", parts: [{ text: "hidden", thought: true }] }, index: 0 }] },
    { candidates: [{ content: { parts: [{ text: "Héllo" }, { text: " 👍" }] }, index: 0 }], usageMetadata: { totalTokenCount: 3 } },
    { candidates: [{ content: { parts: [{ text: "other candidate" }] }, index: 1 }] },
    { candidates: [{ content: { parts: [{ text: " wörld\n\n- a: b" }] } }] },
    { candidates: [{ finishReason: "STOP" }] },
    { usageMetadata: { totalTokenCount: 9 } },
  ),
};

/** A stream of exactly these chunks. `open` never closes it. */
function streamOf(chunks: (string | Uint8Array)[], opts: { open?: boolean; onCancel?: () => void } = {}) {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (i < chunks.length) {
        const c = chunks[i++];
        ctrl.enqueue(typeof c === "string" ? enc.encode(c) : c);
      } else if (!opts.open) ctrl.close();
    },
    cancel: opts.onCancel,
  });
}

async function collect(source: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const text of source) out += text;
  return out;
}

const read = (body: string, format?: StreamFormat) => collect(textDeltas(streamOf([body]), { format }));

async function failure(source: AsyncIterable<string>): Promise<{ text: string; error: StreamError }> {
  let text = "";
  try {
    for await (const t of source) text += t;
  } catch (error) {
    return { text, error: error as StreamError };
  }
  throw new Error("expected the stream to fail");
}

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  __resetWarnOnce();
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe("textDeltas", () => {
  for (const [name, { format, body }] of Object.entries(FIXTURES)) {
    test(`${name}: the exact text at every byte split, named and auto`, async () => {
      for (const variant of [body, body.replace(/\n/g, "\r\n"), body.replace(/\n/g, "\r")]) {
        const bytes = enc.encode(variant);
        for (let i = 0; i <= bytes.length; i++) {
          const split = () => streamOf([bytes.slice(0, i), bytes.slice(i)]);
          expect(await collect(textDeltas(split(), { format }))).toBe(TEXT);
          expect(await collect(textDeltas(split()))).toBe(TEXT);
        }
        const single = Array.from(bytes, (b) => new Uint8Array([b]));
        expect(await collect(textDeltas(streamOf(single)))).toBe(TEXT);
      }
      expect(warn).not.toHaveBeenCalled();
    });
  }

  test("comments, a BOM, id and retry, multi-line data, and a last event with no blank line", async () => {
    const body =
      "\uFEFF: keep-alive\n\nid: 1\nretry: 10\ndata: {\"choices\":\ndata: [{\"delta\":{\"content\":\"a\"}}]}\n\n" +
      'event: x\n\ndata:{"choices":[{"delta":{"content":"b"}}]}';
    expect(await read(body)).toBe("ab");
  });

  test("an event of several data lines is the same at every split, whatever ends its lines", async () => {
    const lines = ["data: a", "data: b", "data:", "data: c", "", "event: x", "data: d", "data: e", "", ""];
    for (const eol of ["\n", "\r\n", "\r"]) {
      const bytes = enc.encode(lines.join(eol));
      const format: StreamFormat = ({ event = "-", data }) => `[${event}|${data}]`;
      const splits = [Array.from(bytes, (b) => new Uint8Array([b]))];
      for (let i = 0; i <= bytes.length; i++) {
        for (let j = i; j <= bytes.length; j++) splits.push([bytes.slice(0, i), bytes.slice(i, j), bytes.slice(j)]);
      }
      for (const chunks of splits) {
        expect(await collect(textDeltas(streamOf(chunks), { format }))).toBe("[-|a\nb\n\nc][x|d\ne]");
      }
    }
  });

  test("text that resumes after something else starts a new block, at every split", async () => {
    const block = (index: number, content_block: object, delta?: object) => [
      { type: "content_block_start", index, content_block },
      ...(delta ? [{ type: "content_block_delta", index, delta }] : []),
      { type: "content_block_stop", index },
    ];
    const say = (id: string, delta: string) => [{ type: "text-start", id }, { type: "text-delta", id, delta }, { type: "text-end", id }];
    const out = (item_id: string, delta: string) => [
      { type: "response.output_item.added", item: { type: "message", id: item_id } },
      { type: "response.content_part.added", item_id, part: { type: "output_text", text: "" } },
      { type: "response.output_text.delta", item_id, delta },
    ];
    const cases: Record<string, object[]> = {
      "ai-sdk tool": [...say("1", "Let me check."), { type: "tool-input-start", toolCallId: "c" }, { type: "tool-output-available", toolCallId: "c" }, ...say("2", "# Result")],
      "ai-sdk step": [{ type: "start-step" }, ...say("0", "Let me check."), { type: "finish-step" }, { type: "start-step" }, ...say("0", "# Result")],
      anthropic: [
        ...block(0, { type: "text", text: "" }, { type: "text_delta", text: "Let me check." }),
        ...block(1, { type: "tool_use", name: "t" }, { type: "input_json_delta", partial_json: "{}" }),
        ...block(2, { type: "text", text: "" }, { type: "text_delta", text: "# Result" }),
      ],
      responses: [...out("a", "Let me check."), { type: "response.output_item.added", item: { type: "web_search_call" } }, ...out("b", "# Result")],
      chat: [chat({ content: "Let me check." }), chat({ tool_calls: [{}] }), { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }, chat({ content: "# Result" })],
      gemini: [{ text: "Let me check." }, { functionCall: { name: "t" } }, { text: "# Result" }].map((p) => ({ candidates: [{ content: { parts: [p] } }] })),
    };
    for (const [name, list] of Object.entries(cases)) {
      const bytes = enc.encode(sse(...list));
      for (let i = 0; i <= bytes.length; i++) {
        expect([name, await collect(textDeltas(streamOf([bytes.slice(0, i), bytes.slice(i)])))]).toEqual([name, "Let me check.\n\n# Result"]);
      }
    }
    expect(warn).not.toHaveBeenCalled();
  });

  test("a cited answer, split into blocks within a sentence, is not broken up", async () => {
    const cited = ["The grass is ", "green", " and the sky is blue."];
    const anthropic = cited.flatMap((text, index) => [
      // The first block follows thinking, which must not put a gap before the answer.
      ...(index === 0 ? [{ type: "content_block_start", index: 9, content_block: { type: "thinking", thinking: "" } }] : []),
      { type: "content_block_start", index, content_block: { type: "text", text: "", citations: [] } },
      { type: "content_block_delta", index, delta: { type: "citations_delta", citation: {} } },
      { type: "content_block_delta", index, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index },
    ]);
    expect(await read(sse(...anthropic))).toBe(cited.join(""));
    const aiSdk = cited.flatMap((delta, i) => [
      { type: "text-start", id: `${i}` }, { type: "source-document", sourceId: `${i}` }, { type: "text-delta", id: `${i}`, delta }, { type: "text-end", id: `${i}` },
    ]);
    expect(await read(sse({ type: "start-step" }, ...aiSdk))).toBe(cited.join(""));
  });

  test("text in the older Completions shape and in content parts is read", async () => {
    expect(await read(sse({ choices: [{ index: 0, text: "Hel" }] }, { choices: [{ index: 0, text: "lo", finish_reason: "stop" }] }, "[DONE]"))).toBe("Hello");
    expect(await read(sse(chat({ content: [{ type: "thinking", thinking: [] }] }), chat({ content: [{ type: "text", text: "Hi" }] })))).toBe("Hi");
  });

  test("events whose text cannot be read fail instead of rendering nothing", async () => {
    const secret = "s3cret";
    const cases: [string, StreamFormat?][] = [
      [sse({ type: "start" }, { type: "token", content: secret }, { type: "finish" })],
      [sse({ type: "start" }, chat({ content: secret }), "[DONE]")],
      [sse({ choices: [{ index: 0, message: { role: "assistant", content: secret } }] })],
      [sse(chat({ content: { value: secret } }))],
      [sse({ type: "text-delta", textDelta: secret })],
      [sse({ type: "content_block_delta", delta: { type: "text_delta", text: secret } }), "openai"],
      // Not an event stream at all.
      [JSON.stringify({ choices: [{ message: { content: secret } }] }), "openai"],
      [JSON.stringify({ error: secret }), ({ data }) => data],
      [`id: my notes\n# ${secret}\nbody\n`],
    ];
    for (const [body, format] of cases) {
      const { text, error } = await failure(textDeltas(streamOf([body]), { format }));
      expect(text).toBe("");
      expect(error.message).toMatch(/^brookmd: .*no text|nothing to show/);
      expect(error.message).not.toContain(secret);
    }
  });

  test("an answer that has no text for a reason ends quietly", async () => {
    const extra = { type: "gateway-usage", tokens: 1 };
    const bodies = [
      sse(chat({ role: "assistant", content: null, tool_calls: [{ index: 0 }] }), extra, "[DONE]"),
      sse(chat({ role: "assistant", content: "" }), extra, "[DONE]"),
      sse({ type: "start" }, { type: "tool-input-available", toolCallId: "c" }, extra, { type: "finish" }),
      sse({ type: "content_block_start", content_block: { type: "tool_use" } }, extra, { type: "message_stop" }),
      sse({ type: "response.output_item.added", item: { type: "function_call" } }, extra),
      sse({ candidates: [{ content: { parts: [{ functionCall: {} }] } }] }, extra),
      "retry: 10\nid: 1\n\n",
      "",
    ];
    for (const body of bodies) expect(await read(body)).toBe("");
    expect(await read(sse({ a: 1 }), () => null)).toBe("");
  });

  test("a prompt that Gemini blocks is an error", async () => {
    const { error } = await failure(textDeltas(streamOf([sse({ promptFeedback: { blockReason: "SAFETY" } })])));
    expect([error.type, error.message]).toEqual(["SAFETY", "the prompt was blocked (SAFETY)"]);
  });

  test("reading a stream twice, or by two readers, warns", async () => {
    const body = () => streamOf([sse(chat({ content: "a" })), sse(chat({ content: "b" }))]);
    for (const wrap of [(s: AsyncIterable<string>) => s, (s: AsyncIterable<string>) => smoothStream(s, { maxLagMs: 0 })]) {
      __resetWarnOnce();
      warn.mockClear();
      const source = body();
      expect(await collect(wrap(textDeltas(source)))).toBe("ab");
      expect(warn).not.toHaveBeenCalled();
      expect(await collect(wrap(textDeltas(source)))).toBe("");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain("already been read");

      __resetWarnOnce();
      warn.mockClear();
      const shared = body();
      await Promise.all([collect(wrap(textDeltas(shared))), collect(wrap(textDeltas(shared)))]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain("two readers");
    }

    __resetWarnOnce();
    warn.mockClear();
    const failed = new Response("no", { status: 500 });
    await failure(textDeltas(failed));
    expect(await collect(textDeltas(failed))).toBe("");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("[DONE] ends the stream and cancels a response the server leaves open", async () => {
    let cancelled = false;
    const source = streamOf([sse(chat({ content: "a" }), "[DONE]", chat({ content: "late" }))], {
      open: true,
      onCancel: () => (cancelled = true),
    });
    expect(await collect(textDeltas(source))).toBe("a");
    expect(cancelled).toBe(true);
  });

  test("a refusal is shown, because it is the answer", async () => {
    expect(await read(sse(chat({ refusal: "I can't help with that." })))).toBe("I can't help with that.");
    expect(await read(sse({ type: "response.refusal.delta", delta: "No." }))).toBe("No.");
  });

  test("a format function reads any event, and JSON that is not valid is left undefined", async () => {
    const seen: unknown[] = [];
    const text = await read("event: token\ndata: hi\n\ndata: {\"t\":\" there\"}\n\n", (e) => {
      seen.push(e);
      return e.event === "token" ? e.data : (e.json as { t: string }).t;
    });
    expect(text).toBe("hi there");
    expect(seen).toEqual([{ event: "token", data: "hi", json: undefined }, { data: '{"t":" there"}', json: { t: " there" } }]);
    const { text: before, error } = await failure(
      textDeltas(streamOf(["data: a\n\ndata: b\n\n"]), {
        format: ({ data }) => {
          if (data === "b") throw new Error("mine");
          return data;
        },
      }),
    );
    expect([before, error.message]).toEqual(["a", "mine"]);
  });

  test("auto keeps the first format it recognises", async () => {
    const body = sse(chat({ content: "a" }), { type: "text-delta", delta: "x" }, chat({ content: "b" }));
    expect(await read(body)).toBe("ab");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("an unknown or malformed event is skipped, with a warning that never shows the payload", async () => {
    expect(await read(sse(chat({ content: "a" }), { type: "novel", secret: "s3cret" }, "{s3cret", chat({ content: "b" })))).toBe("ab");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('"novel"');
    expect(warn.mock.calls[0][0]).not.toContain("s3cret");
  });

  test("a stream with no event it knows fails instead of rendering nothing", async () => {
    const { error } = await failure(textDeltas(streamOf([sse({ token: "s3cret" }, "[DONE]")])));
    expect(error.message).toContain("format");
    expect(error.message).not.toContain("s3cret");
    expect(await read(": ping\n\n")).toBe("");
    expect(await read(sse({ type: "ping" }))).toBe("");
  });

  test("a body that is not an event stream passes through unchanged, at every split", async () => {
    for (const text of ["# Hi\n\ndata: x", "\n\nretro 👍", "data", "e", "", "\r\n", "event horizon\n"]) {
      const bytes = enc.encode(text);
      for (let i = 0; i <= bytes.length; i++) {
        expect(await collect(textDeltas(streamOf([bytes.slice(0, i), bytes.slice(i)])))).toBe(text);
      }
    }
  });

  test("provider errors throw their message and type, after the text before them", async () => {
    const cases: [string, string, string][] = [
      [named({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } } as never), "Overloaded", "overloaded_error"],
      [sse({ type: "error", code: "ERR_SOMETHING", message: "Went wrong" }), "Went wrong", "ERR_SOMETHING"],
      [sse({ type: "response.failed", response: { error: { code: "server_error", message: "No answer" } } }), "No answer", "server_error"],
      [sse({ type: "error", errorText: "Tool broke" }), "Tool broke", "error"],
      [sse({ error: { code: 429, message: "Slow down" } }), "Slow down", "429"],
      [sse({ error: "plain" }), "plain", "error"],
      ["event: error\ndata: boom\n\n", "boom", "error"],
    ];
    for (const [frame, message, type] of cases) {
      const { error, text } = await failure(textDeltas(streamOf([sse(chat({ content: "so far" })) + frame])));
      expect([text, error.message, error.type]).toEqual(["so far", message, type]);
    }
  });

  test("a response that is not ok throws its status and is cancelled", async () => {
    let cancelled = false;
    const res = new Response(streamOf(["nope"], { open: true, onCancel: () => (cancelled = true) }), { status: 500 });
    const { error } = await failure(textDeltas(res));
    expect(error.status).toBe(500);
    expect(error.message).toContain("500");
    expect(cancelled).toBe(true);
  });

  test("leaving the loop, return() during a read, and an abort all cancel the response", async () => {
    const open = (onCancel: () => void) => streamOf([sse(chat({ content: "a" }))], { open: true, onCancel });
    let cancelled = 0;
    for await (const _ of textDeltas(open(() => cancelled++))) break;
    expect(cancelled).toBe(1);

    const it = textDeltas(open(() => cancelled++))[Symbol.asyncIterator]();
    expect((await it.next()).value).toBe("a");
    const pending = it.next();
    void it.return!();
    expect(cancelled).toBe(2);
    expect((await pending).done).toBe(true);

    const ac = new AbortController();
    const rest = collect(textDeltas(open(() => cancelled++), { signal: ac.signal }));
    await new Promise((r) => setTimeout(r, 0));
    ac.abort();
    expect(await rest).toBe("a");
    expect(cancelled).toBe(3);
  });

  test("one iterable per source, so that it can be called in a render", () => {
    const res = new Response("x");
    expect(textDeltas(res)).toBe(textDeltas(res, { format: () => null }));
    expect(textDeltas(new Response("x"))).not.toBe(textDeltas(res));
    expect(smoothStream(textDeltas(res))).toBe(smoothStream(textDeltas(res)));
  });

  test("one long event over many chunks is scanned once, not once per chunk", async () => {
    const n = 2000;
    const body = [`data: {"choices":[{"delta":{"content":"`, ...Array<string>(n).fill("x".repeat(64)), `"}}]}\n\n`];
    const size = body.join("").length;
    let scanned = 0;
    const exec = RegExp.prototype.exec;
    const spy = spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, text: string) {
      scanned += text.length;
      return exec.call(this, text);
    });
    try {
      expect((await collect(textDeltas(streamOf(body), { format: "openai" }))).length).toBe(n * 64);
    } finally {
      spy.mockRestore();
    }
    expect(scanned).toBeGreaterThanOrEqual(size); // the spy sees the scan at all
    expect(scanned).toBeLessThan(size * 2);
  });
});

/** Time moves only in `advance`, which lets the promises between timers settle. */
class FakeClock implements SmoothClock {
  time = 0;
  private timers = new Map<number, { at: number; run: () => void }>();
  private id = 0;
  now = () => this.time;
  setTimeout = (run: () => void, ms: number) => {
    this.timers.set(++this.id, { at: this.time + ms, run });
    return this.id;
  };
  clearTimeout = (id: unknown) => void this.timers.delete(id as number);
  get pending() {
    return this.timers.size;
  }
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      await settle();
      const next = [...this.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.time = Math.max(this.time, next[1].at);
      next[1].run();
    }
    this.time = end;
    await settle();
  }
}
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

/** A source pushed by hand. */
function manual() {
  const queue: string[] = [];
  let ended = false;
  let error: unknown;
  let returned = 0;
  let wake: (() => void) | null = null;
  const poke = () => (wake?.(), (wake = null));
  return {
    push: (t: string) => (queue.push(t), poke()),
    end: () => ((ended = true), poke()),
    fail: (e: unknown) => ((error = e), poke()),
    get returned() {
      return returned;
    },
    iterator: {
      async next(): Promise<IteratorResult<string>> {
        while (queue.length === 0 && !ended && error === undefined) await new Promise<void>((r) => (wake = r));
        if (queue.length > 0) return { value: queue.shift()!, done: false };
        if (error !== undefined) throw error;
        return { value: undefined, done: true };
      },
      async return(): Promise<IteratorResult<string>> {
        returned++;
        return { value: undefined, done: true };
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    },
  };
}

// Deterministic, so a failure can be repeated.
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const RICH = "Smooth 👍🏽 text, 👨‍👩‍👧 family; 日本語のテキスト and e\u0301 — done. ".repeat(6);

describe("smoothStream", () => {
  for (const unit of ["word", "grapheme"] as const) {
    test(`${unit}: any chunking gives the same text, within maxLagMs, with no split character`, async () => {
      const boundaries = new Set<number>([RICH.length]);
      for (const { index } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(RICH)) boundaries.add(index);
      for (let seed = 1; seed <= 25; seed++) {
        const next = random(seed);
        const clock = new FakeClock();
        const src = manual();
        const maxLagMs = 100 + Math.floor(next() * 400);
        let out = "";
        const done = (async () => {
          for await (const t of smoothStream(src.iterator, { clock, maxLagMs, unit })) {
            out += t;
            expect(boundaries.has(out.length)).toBe(true);
          }
        })();
        const arrived: { end: number; at: number }[] = [];
        for (let i = 0; i < RICH.length; ) {
          const n = 1 + Math.floor(next() * 30);
          src.push(RICH.slice(i, i + n));
          i = Math.min(RICH.length, i + n);
          arrived.push({ end: i, at: clock.time });
          for (let gap = Math.floor(next() * 80); gap > 0; gap -= 5) {
            await clock.advance(Math.min(5, gap));
            for (const a of arrived) if (a.at + maxLagMs <= clock.time) expect(out.length).toBeGreaterThanOrEqual(a.end);
          }
        }
        src.end();
        await settle();
        await done;
        expect(out).toBe(RICH);
        expect(clock.pending).toBe(0);
      }
    });
  }

  test("a burst is spread out instead of shown at once, and the end flushes the rest", async () => {
    const clock = new FakeClock();
    const src = manual();
    const sizes: number[] = [];
    const done = (async () => {
      for await (const t of smoothStream(src.iterator, { clock })) sizes.push(t.length);
    })();
    src.push("word ".repeat(80));
    await clock.advance(200);
    const sofar = sizes.reduce((a, b) => a + b, 0);
    expect(sofar).toBeGreaterThan(120);
    expect(sofar).toBeLessThan(280);
    expect(Math.max(...sizes)).toBeLessThan(40);
    src.end();
    await settle(); // no time passes
    await done;
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(400);
  });

  test("charsPerSecond is the slowest pace", async () => {
    const clock = new FakeClock();
    const src = manual();
    let out = "";
    void (async () => {
      for await (const t of smoothStream(src.iterator, { clock, charsPerSecond: 1000, maxLagMs: 10_000, unit: "grapheme" })) out += t;
    })();
    src.push("x".repeat(500));
    await clock.advance(100);
    expect(out.length).toBeGreaterThan(80);
    expect(out.length).toBeLessThanOrEqual(100);
  });

  test("an emoji cut between chunks is never released in halves", async () => {
    const clock = new FakeClock();
    const src = manual();
    const parts: string[] = [];
    const done = (async () => {
      for await (const t of smoothStream(src.iterator, { clock })) parts.push(t);
    })();
    src.push("ok \uD83D");
    await clock.advance(2000); // far past the deadline
    expect(parts.join("")).toBe("ok ");
    src.push("\uDC4D");
    src.end();
    await settle();
    await done;
    expect(parts.join("")).toBe("ok 👍");
  });

  test("a source error arrives after the text before it", async () => {
    const clock = new FakeClock();
    const src = manual();
    const result = failure(smoothStream(src.iterator, { clock }));
    src.push("all of this");
    await settle();
    src.fail(new Error("cut"));
    const { text, error } = await result;
    expect([text, error.message]).toEqual(["all of this", "cut"]);
  });

  test("return() while waiting, and an abort, close the source at once", async () => {
    const src = manual();
    const it = smoothStream(src.iterator, { clock: new FakeClock() })[Symbol.asyncIterator]();
    const pending = it.next();
    await settle();
    void it.return!();
    expect(src.returned).toBe(1);
    expect((await pending).done).toBe(true);

    const other = manual();
    const ac = new AbortController();
    const all = collect(smoothStream(other.iterator, { signal: ac.signal }));
    await settle();
    ac.abort();
    expect(await all).toBe("");
    expect(other.returned).toBe(1);
  });

  test("a source that can be started over still can", async () => {
    const again = {
      async *[Symbol.asyncIterator]() {
        yield "a";
        yield "b";
      },
    };
    const smooth = smoothStream(again);
    expect(await collect(smooth)).toBe("ab");
    expect(await collect(smooth)).toBe("ab");
  });

  for (const [why, globals] of [
    ["the page is hidden", { document: { visibilityState: "hidden" } }],
    ["the user prefers reduced motion", { matchMedia: () => ({ matches: true }) }],
  ] as const) {
    test(`passes straight through when ${why}`, async () => {
      const g = globalThis as Record<string, unknown>;
      const saved = Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
      for (const [k, v] of Object.entries(globals)) Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
      try {
        const src = manual();
        const parts: string[] = [];
        void (async () => {
          for await (const t of smoothStream(src.iterator, { clock: new FakeClock() })) parts.push(t);
        })();
        src.push("one two three ");
        await settle();
        src.push("four");
        await settle();
        expect(parts).toEqual(["one two three ", "four"]);
        const shown: string[] = [];
        smoothText((t) => shown.push(t), { clock: new FakeClock() }).update("one two");
        expect(shown).toEqual(["one two"]);
        src.end();
      } finally {
        for (const [k, d] of saved) d ? Object.defineProperty(g, k, d) : delete g[k];
      }
    });
  }
});

describe("smoothText", () => {
  function setup(options: Parameters<typeof smoothText>[1] = {}) {
    const clock = new FakeClock();
    const calls: [string, boolean][] = [];
    return { clock, calls, smooth: smoothText((t, d) => calls.push([t, d]), { clock, ...options }) };
  }

  test("each call shows a longer prefix, and all of it is out within maxLagMs", async () => {
    const { clock, calls, smooth } = setup();
    for (let i = 7; i < RICH.length; i += 7) {
      smooth.update(RICH.slice(0, i));
      await clock.advance(10);
    }
    smooth.update(RICH);
    await clock.advance(400);
    expect(calls.length).toBeGreaterThan(20);
    let before = 0;
    for (const [text, done] of calls) {
      expect(RICH.startsWith(text)).toBe(true);
      expect(text.length).toBeGreaterThan(before);
      expect(done).toBe(false);
      before = text.length;
    }
    expect(calls.at(-1)![0]).toBe(RICH);
    expect(clock.pending).toBe(0);
  });

  test("done shows the rest at once; so does text that replaces the document", async () => {
    const { clock, calls, smooth } = setup();
    smooth.update("some words here");
    expect(calls).toEqual([]);
    smooth.update("some words here", { done: true });
    expect(calls).toEqual([["some words here", true]]);
    smooth.update("some words here", { done: true }); // no change
    smooth.update("other", {});
    expect(calls.slice(1)).toEqual([["other", false]]);
    smooth.update("other text");
    await clock.advance(400);
    expect(calls.at(-1)).toEqual(["other text", false]);
  });

  test("text already on screen is not typed out again, and dispose stops everything", async () => {
    const { clock, calls, smooth } = setup({ initial: "restored " });
    smooth.update("restored ");
    smooth.update("restored message");
    expect(calls).toEqual([]);
    smooth.dispose();
    smooth.update("restored message, longer", { done: true });
    await clock.advance(1000);
    expect(calls).toEqual([]);
    expect(clock.pending).toBe(0);
  });
});

test("the entry imports only the decoder and the warning helper, and the main entries never import it statically", () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  const imports = (f: string) => [...src(f).matchAll(/^(?:import|export)[^;]*?from "([^"]+)"/gm)].map((m) => m[1]);
  expect([...new Set(imports("stream.ts"))].sort()).toEqual(["./sse", "./warn"]);
  expect(imports("sse.ts")).toEqual(["./warn"]);
  for (const f of ["index.ts", "client.ts", "react.tsx", "dom.ts", "element.ts"]) {
    expect(imports(f).filter((i) => /\/(sse|stream)/.test(i))).toEqual([]);
  }
});
