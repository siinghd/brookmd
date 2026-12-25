import { test, expect, beforeAll, afterAll, beforeEach, afterEach, spyOn } from "bun:test";
import { act, StrictMode, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { __resetDefaultPool } from "../src/client";
import { useBrookMarkdownString, BrookMarkdown } from "../src/react";
import { Enhance } from "../src/enhance-react";
import { katexEnhancer, mermaidEnhancer } from "../src/enhance";
import { __resetWarnOnce } from "../src/warn";
import { fakeKatex, fakeMermaid, frames, haveWasm, installPage, MATH } from "./enhance-harness";

const parserTest = haveWasm ? test : test.skip;
const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

let restore: () => void;
let actBefore: boolean | undefined;
let errors: ReturnType<typeof spyOn>;
let warnings: ReturnType<typeof spyOn>;
beforeAll(async () => {
  ({ restore } = await installPage());
  actBefore = g.IS_REACT_ACT_ENVIRONMENT;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  __resetDefaultPool();
});
afterAll(() => {
  __resetDefaultPool();
  restore();
  g.IS_REACT_ACT_ENVIRONMENT = actBefore;
});
beforeEach(() => {
  document.body.innerHTML = "";
  __resetWarnOnce();
  errors = spyOn(console, "error").mockImplementation(() => {});
  warnings = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  // React reports a DOM it cannot reconcile here, or by throwing out of act().
  // Other suites leave never-ready fake workers behind, whose 20 s timers may log
  // during ours; those are not about this page.
  const ours = errors.mock.calls.filter((args: unknown[]) => !args.some((a) => /worker did not become ready/.test(String(a))));
  expect(ours).toEqual([]);
  errors.mockRestore();
  warnings.mockRestore();
  __resetWarnOnce();
});

const settle = () => act(async () => void (await frames()));

async function mount(node: ReactNode) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const reactRoot = createRoot(host);
  const render = async (next: ReactNode) => {
    await act(async () => reactRoot.render(next));
    await settle();
  };
  await render(node);
  return { host, render, unmount: () => act(async () => reactRoot.unmount()) };
}

type Overrides = Parameters<typeof BrookMarkdown>[0]["components"];
function Message({ text, done = true, components }: { text: string; done?: boolean; components?: Overrides }) {
  const client = useBrookMarkdownString(text, { config: MATH, streaming: !done });
  return <BrookMarkdown client={client} components={components} />;
}

const outputs = (host: Element) => [...host.querySelectorAll(".brook-math-output")].map((n) => n.textContent);

const PATHS: [string, Overrides][] = [
  ["innerHTML", undefined],
  // Any tag override makes React own every node of the block, `.math` included.
  ["components", { p: (p: any) => <p data-mine="" {...p} /> }],
];

for (const [name, components] of PATHS) {
  parserTest(`${name} path: stream, divergence swap, rerender and unmount`, async () => {
    const katex = fakeKatex();
    const lib = fakeMermaid();
    const enhancers = [katexEnhancer(katex), mermaidEnhancer(lib)];
    const view = (text: string, done: boolean, n = 0) => (
      <Enhance with={enhancers}>
        <i>{n}</i>
        <Message text={text} done={done} components={components} />
      </Enhance>
    );
    const { host, render, unmount } = await mount(view("sum $a", false));
    await render(view("sum $a$ and $b$ then", false));
    expect(katex.calls).toEqual([]);

    const full = "sum $a$ and $b$ then\n\n$$\nE\n$$\n\n```mermaid\ngraph TD; A-->B\n```\n\nend";
    await render(view(full, true));
    expect(outputs(host)).toEqual(["<<a>>", "<<b>>", "<<E>>"]);
    expect(katex.calls.length).toBe(3);
    expect(host.querySelectorAll("svg").length).toBe(1);

    await render(view(full, true, 1));
    expect(katex.calls.length).toBe(3);

    // Same shape: React updates the text inside `.math` in place.
    await render(view(full.replace("$b$", "$c$"), true, 1));
    expect(outputs(host)).toEqual(["<<a>>", "<<c>>", "<<E>>"]);
    // Different shape: React removes and inserts nodes around our output.
    await render(view(full.replace("$a$ and $b$ then", "**x** $d$ `y`").replace("A-->B", "Z"), true, 1));
    expect(outputs(host)).toEqual(["<<d>>", "<<E>>"]);
    expect(host.querySelector("p")!.textContent).toBe("sum x d<<d>> y");
    expect(lib.state.sources.at(-1)).toBe("graph TD; Z\n");
    expect(host.querySelectorAll("svg").length).toBe(1);

    await render(view("no math", true, 2));
    expect(outputs(host)).toEqual([]);
    await unmount();
    expect(host.innerHTML).toBe("");
  });
}

parserTest("covers messages added later, drops removed ones, and leaves the raw DOM when it goes", async () => {
  const katex = fakeKatex();
  const enhancers = [katexEnhancer(katex)];
  const thread = (texts: string[]) => (
    <Enhance with={enhancers}>{texts.map((t) => <Message key={t} text={t} />)}</Enhance>
  );
  const { host, render } = await mount(thread(["$a$"]));
  await render(thread(["$a$", "$b$"]));
  await render(thread(["$b$"]));
  expect(katex.calls).toEqual(["a", "b"]);
  expect(outputs(host)).toEqual(["<<b>>"]);
  expect((host.firstElementChild as HTMLElement).style.display).toBe("contents");
});

parserTest("StrictMode typesets the page once in the end", async () => {
  const katex = fakeKatex();
  const enhancers = [katexEnhancer(katex)];
  const { host } = await mount(
    <StrictMode>
      <Enhance with={enhancers}>
        <Message text="$a$" />
      </Enhance>
    </StrictMode>,
  );
  expect(katex.calls).toEqual(["a"]);
  expect(outputs(host)).toEqual(["<<a>>"]);
});

test("an inline array of stable enhancers is fine; new enhancers every render warn once", async () => {
  const html = { __html: '<span class="math">a</span>' };
  const body = <div className="brook-block" dangerouslySetInnerHTML={html} />;
  const stable = fakeKatex();
  const enhancer = katexEnhancer(stable);
  const a = await mount(<Enhance with={[enhancer]}>{body}</Enhance>);
  for (let i = 0; i < 5; i++) await a.render(<Enhance with={[enhancer]}>{body}</Enhance>);
  expect(stable.calls.length).toBe(1);
  expect(warnings.mock.calls.length).toBe(0);

  const churned = fakeKatex();
  const b = await mount(<Enhance with={[katexEnhancer(churned)]}>{body}</Enhance>);
  for (let i = 0; i < 5; i++) await b.render(<Enhance with={[katexEnhancer(churned)]}>{body}</Enhance>);
  expect(churned.calls.length).toBe(6);
  expect(warnings.mock.calls.length).toBe(1);
  expect(outputs(b.host)).toEqual(["<<a>>"]);
});

test("renders on the server as a plain wrapper", () => {
  expect(renderToString(<Enhance with={[]}>hi</Enhance>)).toBe('<div style="display:contents">hi</div>');
});
