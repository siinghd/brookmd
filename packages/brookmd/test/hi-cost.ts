import { highlight } from "../src/hi";

/**
 * Timing for the highlighter's linearity tests that a busy machine cannot fail.
 *
 * Three things keep other work out of the answer: CPU time is read instead of the
 * clock, so time spent waiting for a core does not count; each side keeps its best
 * run, so one slow run decides nothing; and only the ratio of two runs made next
 * to each other is judged. A pattern that really is quadratic is slow on every
 * attempt, so retrying does not hide it.
 */
const { cpuUsage } = process as unknown as {
  cpuUsage(since?: { user: number; system: number }): { user: number; system: number };
};

/** CPU time of `run`, in microseconds. */
function cpu(run: () => void): number {
  const before = cpuUsage();
  run();
  const used = cpuUsage(before);
  return used.user + used.system;
}

/** Retries stop here, so a table that is slow every time fails soon. */
const BUDGET_US = 2_000_000;

/**
 * How many times `subject` costs what `control` does. Returns as soon as the ratio
 * is under `limit`, and otherwise retries: a few times for a slow subject, up to
 * 40 times for one so quick that a garbage collection outweighs it.
 */
export function costRatio(subject: () => void, control: () => void, limit: number): number {
  let ratio = Infinity;
  let bestSubject = Infinity;
  let bestControl = Infinity;
  let spent = 0;
  for (let i = 0; i < 40 && ratio >= limit && (i < 4 || spent < BUDGET_US); i++) {
    // A big heap left by earlier tests makes every run collect it.
    if (i >= 3) Bun.gc(true);
    bestControl = Math.min(bestControl, Math.max(cpu(control), 1));
    const cost = cpu(subject);
    bestSubject = Math.min(bestSubject, cost);
    spent += cost;
    ratio = bestSubject / bestControl;
  }
  return ratio;
}

/** {@link scaling} at or above this is not linear. */
export const SCALING_LIMIT = 2.5;

/**
 * One input of `size` characters against sixteen of a sixteenth: the same characters either way, so a
 * linear table costs about the same (ratio 1) and a quadratic one 16 times more.
 */
export function scaling(lang: string, shape: (n: number) => string, size = 24_000): number {
  const large = shape(size);
  const small = shape(size / 16);
  return costRatio(
    () => highlight(large, lang),
    () => {
      for (let i = 0; i < 16; i++) highlight(small, lang);
    },
    SCALING_LIMIT,
  );
}
