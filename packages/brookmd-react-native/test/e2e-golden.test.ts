import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EXPECTED } from "../../../examples/rn-e2e/golden";

// The e2e app runs only on demand, on a device. Its copy of the goldens went stale
// unnoticed once, so compare it with the Rust source on every test run.
const rust = readFileSync(fileURLToPath(new URL("../../../crates/brookmd-ffi/tests/wire_golden.rs", import.meta.url).href), "utf8");

const golden = (name: string): string | undefined =>
  new RegExp(`const ${name}: &str = r(#+)"([\\s\\S]*?)"\\1`).exec(rust)?.[2];

test("the e2e app expects the same wire as the Rust goldens", () => {
  const source = ["OFF_APPEND_0", "OFF_APPEND_1", "OFF_APPEND_2", "OFF_FINALIZE"].map(golden);
  expect(source).not.toContain(undefined);
  expect([...EXPECTED]).toEqual(source as string[]);
});
