import { expect, test } from "bun:test";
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
