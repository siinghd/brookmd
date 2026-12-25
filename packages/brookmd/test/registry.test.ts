/**
 * `web/public/r/message-response.json` is what `npx shadcn add <url>` installs. It is
 * generated from `web/registry/`, so a stale copy would hand people old code.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const WEB = path.resolve(import.meta.dir, "../../../web");
const PKG = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../package.json"), "utf8"));
const item = JSON.parse(readFileSync(path.join(WEB, "public/r/message-response.json"), "utf8"));

describe("registry item: message-response", () => {
  test("holds the current source (else run `node web/scripts/build-registry.mjs`)", () => {
    expect(item.files).toHaveLength(1);
    expect(item.files[0].content).toBe(readFileSync(path.join(WEB, item.files[0].path), "utf8"));
  });

  test("installs every package it imports", () => {
    const imports = [...item.files[0].content.matchAll(/(?:from|import) "([^"]+)"/g)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(2);
    for (const spec of imports.filter((s) => s !== "react")) {
      const name = spec.split("/")[0];
      expect(item.dependencies).toContain(name);
      expect(Object.keys(PKG.exports)).toContain(`.${spec.slice(name.length)}`);
    }
  });
});
