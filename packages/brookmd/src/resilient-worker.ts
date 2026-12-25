import type { FromWorker, ToWorker, WorkerLike } from "./types-core";

type Fallback = typeof import("./worker-fallback");
type Listener = Parameters<WorkerLike["addEventListener"]>[1];

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

// The packaged worker file failed on this page and its replacement started, so
// later workers skip the attempt. Cleared if the replacement ever fails.
let preferFallback = false;

/** TEST-ONLY: forget that an earlier worker had to fall back. */
export function __resetWorkerFallback(): void {
  preferFallback = false;
}

/**
 * A worker that survives its script not loading. It starts `primary`; if that
 * fails before it first answers, whichever way the browser reports it, the
 * embedded worker takes its place and is sent everything posted so far. From the
 * first answer on it only passes messages through, and a failure is the pool's
 * to handle as before.
 *
 * `primary` is null where there is nothing to try first.
 */
export function createResilientWorker(
  primary: (() => WorkerLike) | null,
  loadFallback: () => Promise<Fallback>,
): WorkerLike {
  const listeners: Record<string, Listener[]> = {};
  const emit = (type: string, ev: { data: FromWorker; message?: string }) => {
    for (const listener of listeners[type] ?? []) listener(ev);
  };
  let current: WorkerLike | null = null;
  let terminated = false;
  /** Everything posted before the first answer; null once there was one. */
  let unanswered: ToWorker[] | null = [];

  /** Drive `worker`. `failed` gets a failure from before its first answer. */
  const adopt = (worker: WorkerLike, onReady: () => void, failed: (cause: string) => void) => {
    current = worker;
    const listen = (type: "message" | "error" | "messageerror", beforeAnswer: Listener) =>
      worker.addEventListener(type, (ev) => {
        if (worker !== current) return; // already replaced
        if (unanswered) beforeAnswer(ev);
        else emit(type, ev);
      });
    listen("error", (ev) => failed(ev.message ?? ""));
    listen("messageerror", () => failed("a message could not be deserialized"));
    listen("message", (ev) => {
      if (ev.data.type === "error" && ev.data.fatal) return failed(ev.data.message);
      unanswered = null;
      onReady();
      emit("message", ev);
    });
  };

  const fallBack = async (cause: string | null) => {
    current?.terminate();
    current = null;
    let fallback: Fallback | undefined;
    const failed = (fallbackCause: string) => {
      current = null; // the pool terminates us; nothing here answers any more
      preferFallback = false;
      if (terminated) return;
      const message = fallback
        ? fallback.explainFailure(cause, fallbackCause)
        : `${cause === null ? "" : `${cause || "the worker file could not be loaded"}; `}loading its replacement failed too: ${fallbackCause}. It may need a page reload.`;
      emit("error", { message } as Parameters<Listener>[0]);
    };
    try {
      fallback = await loadFallback();
      if (terminated) return;
      const worker = await fallback.startFallbackWorker(cause);
      if (terminated) return worker.terminate();
      adopt(
        worker,
        () => {
          if (primary) preferFallback = true;
        },
        (fallbackCause) => {
          worker.terminate();
          failed(fallbackCause);
        },
      );
      for (const msg of unanswered ?? []) worker.postMessage(msg);
    } catch (e) {
      failed(text(e));
    }
  };

  if (primary && !preferFallback) {
    try {
      adopt(primary(), () => {}, fallBack);
    } catch (e) {
      // Chromium throws here for a script on another origin; other browsers fire
      // `error` on the worker instead.
      void fallBack(text(e));
    }
  } else {
    void fallBack(null);
  }

  return {
    postMessage(msg) {
      unanswered?.push(msg);
      current?.postMessage(msg);
    },
    addEventListener(type, listener) {
      (listeners[type] ??= []).push(listener);
    },
    terminate() {
      terminated = true;
      unanswered = null;
      current?.terminate();
      current = null;
    },
  };
}
