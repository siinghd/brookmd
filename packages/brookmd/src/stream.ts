/**
 * brookmd/stream: from a model's response to text you can render.
 *
 *   - `textDeltas(response)`: the text inside an LLM endpoint's event stream
 *   - `smoothStream(deltas)`: the same text at an even pace instead of in bursts
 *   - `smoothText(onText)`: that pacing for a string that grows
 *
 * Framework-free and without side effects.
 */
import { decodeTextDeltas, singleUse, type TextDeltasOptions, type TextSource } from "./sse";
import { warnOnce } from "./warn";

export type { StreamError, StreamEvent, StreamFormat, TextDeltasOptions } from "./sse";

// Written inline in JSX, `stream={textDeltas(response)}` runs on every render, and a
// new iterable each time would restart a response that can only be read once. The
// same source therefore gives the same iterable.
const decoded = new WeakMap<TextSource, AsyncIterableIterator<string>>();
const smoothed = new WeakMap<AsyncIterable<string>, AsyncIterable<string>>();

/**
 * The text of a streaming LLM response, delta by delta, for `stream` or
 * `BrookClient.pipeFrom`. Reads the event streams of OpenAI, Anthropic, Gemini,
 * the AI SDK and compatible servers, and any other through a `format` function.
 *
 * Text that resumes after a tool call or reasoning starts on a new line, with a blank
 * line before it, so that its markdown is parsed as a block of its own.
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
    try {
      if (process.env.NODE_ENV !== "production") {
        if ("bodyUsed" in source && source.bodyUsed) {
          warnOnce(
            "text-deltas-body-used",
            "brookmd: the Response given to `textDeltas` has already been read, so there is no text " +
              "left in it. Pass a Response nothing else consumes, or `response.clone()`.",
          );
        }
      }
    } catch {} // no `process`: see warn.ts
    deltas = decodeTextDeltas(source, options);
    decoded.set(source, deltas);
  }
  return deltas;
}

export interface SmoothOptions {
  /**
   * The slowest pace, in UTF-16 units per second. Text speeds up from there as
   * `maxLagMs` requires. By default the pace follows the source alone.
   */
  charsPerSecond?: number;
  /** The longest any text is held back, in milliseconds. Default 400. */
  maxLagMs?: number;
  /** Release whole words (the default) or single characters. */
  unit?: "word" | "grapheme";
  /** Replaces the timers, for tests. */
  clock?: SmoothClock;
}

export interface SmoothClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realClock: SmoothClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** One release per frame at 60 Hz. More would only be coalesced by the renderer. */
const TICK_MS = 16;
/** Text beyond the budget to segment, so that the last unit is seen whole. */
const LOOKAHEAD = 256;

/** Nobody is watching, or they asked for less motion: show text as it arrives. */
function skipPacing(): boolean {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return true;
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

/**
 * Holds text back and says how much of it is due. Every piece that arrived has a
 * deadline, `maxLagMs` later; the pace is the slowest one that meets them all.
 */
class Pacer {
  private readonly maxLag: number;
  private readonly minPace: number;
  private readonly granule: number;
  private readonly segmenter: Intl.Segmenter | null;
  private held = "";
  /** Counts from the start: `released + held.length` is all that has arrived. */
  private released = 0;
  /** The text up to `end` is due at `at + maxLag`. Arrivals within one granule share
   *  the earliest deadline, which bounds this list whatever the number of deltas. */
  private arrivals: { end: number; at: number }[] = [];
  private last = 0;
  private credit = 0;

  constructor({ charsPerSecond = 0, maxLagMs = 400, unit = "word" }: SmoothOptions) {
    this.maxLag = Math.max(0, maxLagMs);
    this.minPace = Math.max(0, charsPerSecond) / 1000;
    this.granule = Math.max(TICK_MS, this.maxLag / 32);
    this.segmenter =
      typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: unit }) : null;
  }

  get empty(): boolean {
    return this.held === "";
  }

  push(text: string, now: number): void {
    if (text === "") return;
    if (this.held === "") {
      this.last = now;
      this.credit = 0;
    }
    this.held += text;
    const end = this.released + this.held.length;
    const newest = this.arrivals[this.arrivals.length - 1];
    if (newest !== undefined && now - newest.at < this.granule) newest.end = end;
    else this.arrivals.push({ end, at: now });
  }

  /** Milliseconds until there may be more to take. */
  wait(now: number): number {
    return Math.max(0, this.last + TICK_MS - now);
  }

  /** The text that is due, possibly none. */
  take(now: number): string {
    if (this.held === "" || (this.maxLag > 0 && now - this.last < TICK_MS)) return "";
    let pace = this.minPace;
    let due = 0;
    for (const { end, at } of this.arrivals) {
      // Late by the next tick is late already.
      if (at + this.maxLag < now + TICK_MS) due = end - this.released;
      else pace = Math.max(pace, (end - this.released) / (at + this.maxLag - this.last));
    }
    this.credit += pace * (now - this.last);
    this.last = now;
    const cut = this.boundary(due, Math.max(due, Math.floor(this.credit)));
    if (cut === 0) return "";
    this.credit = Math.max(0, this.credit - cut);
    return this.release(cut);
  }

  /** Everything, whether it is due or not. */
  rest(): string {
    return this.release(this.held.length);
  }

  private release(length: number): string {
    const text = this.held.slice(0, length);
    this.held = this.held.slice(length);
    this.released += length;
    let spent = 0;
    while (spent < this.arrivals.length && this.arrivals[spent].end <= this.released) spent++;
    if (spent > 0) this.arrivals.splice(0, spent);
    return text;
  }

  // The last place to cut in (0, budget], or, to meet a deadline, the first one at or
  // after `due`. The unit at the very end of the text may still be growing, so it is
  // held until it is due. A lone half of a surrogate pair is never released.
  private boundary(due: number, budget: number): number {
    if (budget === 0) return 0;
    const { held, segmenter } = this;
    const text = held.slice(0, budget + LOOKAHEAD);
    const complete = text.length === held.length;
    let cut = 0;
    if (segmenter !== null) {
      for (const { index, segment } of segmenter.segment(text)) {
        const end = index + segment.length;
        if (end === text.length) break; // still growing, or cut short by the window
        if (end > budget && cut >= due) break;
        cut = end;
      }
      if (cut >= due) return cut;
      // Due, but the unit has not ended.
      cut = complete ? text.length : due;
    } else {
      cut = Math.min(budget, text.length);
    }
    return isHighSurrogate(text.charCodeAt(cut - 1)) ? cut - 1 : cut;
  }
}

/**
 * Release the text of `source` at an even pace. Text is delayed by `maxLagMs` at
 * most, speeds up when it falls behind, and is all released the moment the source
 * ends. Nothing is dropped or reordered, and a character is never split unless its
 * parts arrive further apart than `maxLagMs`. Text passes straight through while the
 * page is hidden or when the user prefers reduced motion.
 *
 * Safe to call during a render: the same `source` returns the same iterable, and the
 * options of the first call apply.
 */
export function smoothStream(
  source: AsyncIterable<string>,
  options: SmoothOptions & {
    /** Ends the iteration and closes the source. Text still held back is dropped. */
    signal?: AbortSignal;
  } = {},
): AsyncIterable<string> {
  let result = smoothed.get(source);
  if (result === undefined) {
    const start = () => pace(source, options);
    // An iterator can be read once, and so can its smooth version. Anything else can
    // be started over.
    result = "next" in source ? start() : { [Symbol.asyncIterator]: start };
    smoothed.set(source, result);
  }
  return result;
}

function pace(source: AsyncIterable<string>, options: SmoothOptions & { signal?: AbortSignal }): AsyncIterableIterator<string> {
  const { clock = realClock, signal } = options;
  const pacer = new Pacer(options);
  const input = source[Symbol.asyncIterator]();
  let state: "open" | "ended" | "failed" | "closed" = "open";
  let failure: unknown;
  let wake = () => {};

  function close(): void {
    signal?.removeEventListener("abort", close);
    const wasOpen = state === "open";
    if (state !== "failed") state = "closed";
    if (wasOpen) {
      // Not awaited: a source that is waiting for its next chunk answers after it.
      Promise.resolve(input.return?.()).catch(() => {});
    }
    wake();
  }

  async function* read(): AsyncGenerator<string, void, undefined> {
    if (signal?.aborted) close();
    signal?.addEventListener("abort", close, { once: true });
    let pulling = false;
    try {
      while (state !== "closed") {
        if (state === "open" && !pulling) {
          pulling = true;
          input.next().then(
            (step) => {
              pulling = false;
              if (state !== "open") return;
              if (step.done) state = "ended";
              else pacer.push(step.value, clock.now());
              wake();
            },
            (error: unknown) => {
              pulling = false;
              if (state !== "open") return;
              state = "failed";
              failure = error;
              wake();
            },
          );
        }
        const over = state !== "open";
        const text = over || skipPacing() ? pacer.rest() : pacer.take(clock.now());
        if (text !== "") yield text;
        else if (over) break;
        else {
          await new Promise<void>((resolve) => {
            const timer = pacer.empty ? undefined : clock.setTimeout(resolve, pacer.wait(clock.now()) || TICK_MS);
            wake = () => {
              if (timer !== undefined) clock.clearTimeout(timer);
              resolve();
            };
          });
          wake = () => {};
        }
      }
      if (state === "failed") throw failure;
    } finally {
      close();
    }
  }

  return singleUse(read(), close);
}

export interface SmoothText {
  /**
   * Give it the whole text so far, on every change. Text that does not extend the
   * last one is a new document and shows at once, as does everything when `done`.
   */
  update(text: string, options?: { done?: boolean }): void;
  /** Stop the timer. `onText` is not called again. */
  dispose(): void;
}

/**
 * {@link smoothStream} for a string that grows, the shape chat hooks hand out.
 * `onText` receives the whole text to show now, ready for `BrookClient.setContent`:
 *
 *     const smooth = smoothText((text, done) => client.setContent(text, { done }));
 *     smooth.update(message, { done: !isStreaming });
 */
export function smoothText(
  onText: (text: string, done: boolean) => void,
  options: SmoothOptions & {
    /** Text that is on screen already, such as a message that was restored. */
    initial?: string;
  } = {},
): SmoothText {
  const { clock = realClock, initial = "" } = options;
  let pacer = new Pacer(options);
  let target = initial;
  let shown = initial.length;
  let done = false;
  let timer: unknown;
  let disposed = false;

  function show(length: number): void {
    shown += length;
    onText(target.slice(0, shown), done);
  }

  function stop(): void {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
  }

  function tick(): void {
    timer = undefined;
    const text = skipPacing() ? pacer.rest() : pacer.take(clock.now());
    schedule();
    if (text !== "") show(text.length);
  }

  function schedule(): void {
    if (timer === undefined && !pacer.empty) timer = clock.setTimeout(tick, pacer.wait(clock.now()) || TICK_MS);
  }

  return {
    update(text, { done: isDone = false } = {}) {
      if (disposed || (text === target && isDone === done)) return;
      const grew = text.startsWith(target);
      const added = text.slice(target.length);
      done = isDone;
      target = text;
      if (!grew || isDone || skipPacing()) {
        stop();
        pacer = new Pacer(options);
        shown = 0;
        show(text.length);
        return;
      }
      pacer.push(added, clock.now());
      schedule();
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
