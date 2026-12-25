import { test, expect, describe, beforeEach, afterEach, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { textDeltas, type StreamError, type StreamFormat } from "../src/stream";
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

test("the entry imports only the decoder and the warning helper, and the main entries never import it statically", () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  const imports = (f: string) => [...src(f).matchAll(/^(?:import|export)[^;]*?from "([^"]+)"/gm)].map((m) => m[1]);
  expect([...new Set(imports("stream.ts"))].sort()).toEqual(["./sse", "./warn"]);
  expect(imports("sse.ts")).toEqual(["./warn"]);
  for (const f of ["index.ts", "client.ts", "react.tsx", "dom.ts", "element.ts"]) {
    expect(imports(f).filter((i) => /\/(sse|stream)/.test(i))).toEqual([]);
  }
});
