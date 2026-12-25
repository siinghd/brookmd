import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type {} from "../src/element-jsx";

test("<brook-markdown> type-checks in React TSX with brookmd/element/jsx", () => {
  // `typecheck:test` is what fails if the typing goes; this pins the attributes.
  const el = <brook-markdown markdown="# hi" gfm-math="true" streaming-highlight="eager" class="chat" />;
  expect(renderToStaticMarkup(el)).toBe(
    '<brook-markdown markdown="# hi" gfm-math="true" streaming-highlight="eager" class="chat"></brook-markdown>',
  );
  // @ts-expect-error not an attribute the element reads
  void (<brook-markdown virtualise="true" />);
});

test("every attribute the element reads has a type", () => {
  const src = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const lists = [...src("element.ts").matchAll(/^const (?:CONFIG|MOUNT)_ATTRS = \[([^\]]+)\]/gm)].map((m) => m[1]).join();
  const read = [...lists.replace(/\/\/.*/g, "").matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]);
  const typed = [...src("element-jsx.ts").matchAll(/^  "?([a-z0-9-]+)"?\?:/gm)].map((m) => m[1]);
  expect(read.length).toBeGreaterThan(15);
  expect(read.filter((name) => !typed.includes(name))).toEqual([]);
});
