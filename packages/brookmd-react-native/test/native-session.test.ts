// The on-device parser factory (src/native-session.ts): every ParserConfig option
// must arrive in the `BrookConfig` record handed to the Rust session. There is no
// JSI host here, so `BrookSession.newWithConfig` is replaced; the generated
// `BrookConfig` with its defaults is the real one. That the record then reaches the
// Rust parser is covered by crates/brookmd-ffi/tests/config_parity.rs.
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import type { ParserConfig } from "brookmd/types";
import type { BrookConfig } from "../src/generated/brook_md_ffi";
import { haveWasm, loadWasm, oneShot } from "./fixtures";

// The TurboModule spec is the only thing native-session needs from react-native,
// whose Flow source bun cannot load.
mock.module("react-native", () => ({ TurboModuleRegistry: { get: () => null } }));

// `Required`, so a new ParserConfig option does not typecheck until it is listed
// here, and then fails below until native-session forwards it. No value is a default.
const EVERY_OPTION: Required<ParserConfig> = {
  gfmAutolinks: false,
  gfmAlerts: false,
  gfmTagfilter: true,
  gfmFootnotes: true,
  footnoteIdPrefix: "m1",
  gfmMath: true,
  dirAuto: true,
  lenientLists: true,
  softBreaks: true,
  cjkFriendly: true,
  a11y: true,
  unsafeHtml: true,
  componentTags: ["Note"],
  inlineComponentTags: ["tik"],
  htmlAllowlist: ["sup"],
  dropHtmlTags: ["b"],
  htmlAttributes: false,
  blockHtml: true,
  allowSchemes: ["file"],
  blockData: true,
  retainCommittedHtml: false,
};

let recordFor: (config: ParserConfig | undefined) => BrookConfig;
let restore = () => {};

beforeAll(async () => {
  const { BrookSession } = await import("../src/generated/brook_md_ffi");
  const { makeNativeParser } = await import("../src/native-session");
  let record: BrookConfig | undefined;
  const spy = spyOn(BrookSession, "newWithConfig").mockImplementation((config) => {
    record = config;
    return {} as ReturnType<typeof BrookSession.newWithConfig>;
  });
  restore = () => spy.mockRestore();
  recordFor = (config) => {
    makeNativeParser(config);
    return record!;
  };
});
afterAll(() => restore());

test("every ParserConfig option reaches the native config", () => {
  const defaults = recordFor(undefined) as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(EVERY_OPTION)) {
    expect(defaults[key], `${key}: the test value is the default, so it proves nothing`).not.toEqual(value);
  }
  expect(recordFor(EVERY_OPTION)).toEqual({ ...EVERY_OPTION, wireDelta: true });
});

test("omitted and undefined options take the native defaults", () => {
  const defaults = recordFor(undefined);
  expect(defaults).toMatchObject({
    gfmAutolinks: true,
    gfmAlerts: true,
    htmlAttributes: true,
    cjkFriendly: false,
    footnoteIdPrefix: undefined,
    retainCommittedHtml: true,
  });
  const undefinedOptions = Object.fromEntries(Object.keys(EVERY_OPTION).map((k) => [k, undefined]));
  expect(recordFor(undefinedOptions as ParserConfig)).toEqual(defaults);
});

test("a numeric footnoteIdPrefix from untyped code becomes a string", () => {
  expect(recordFor({ footnoteIdPrefix: 7 as unknown as string }).footnoteIdPrefix).toBe("7");
  expect(recordFor({ footnoteIdPrefix: null as unknown as string }).footnoteIdPrefix).toBeUndefined();
});

// The native defaults and the web's, compared by what they render.
test.skipIf(!haveWasm)("the native config renders like the web config", async () => {
  const Ctor = await loadWasm();
  const doc = '**注意：**请 https://a.co。好 <sup class="x">y</sup>[^1]\n\n[^1]: note\n';
  const base: ParserConfig = { gfmFootnotes: true, htmlAllowlist: ["sup"] };
  const options: ParserConfig[] = [
    {},
    { cjkFriendly: true },
    { footnoteIdPrefix: "m1" },
    { htmlAttributes: false },
  ];
  const html = options.map((option) => {
    const config = { ...base, ...option };
    const native = oneShot(Ctor, doc, recordFor(config));
    expect(native).toEqual(oneShot(Ctor, doc, config));
    return native.map((b) => b.html).join("");
  });
  expect(new Set(html).size).toBe(options.length);
});
