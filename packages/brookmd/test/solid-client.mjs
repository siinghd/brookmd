// The Solid component on Solid's CLIENT runtime. `bun test` resolves solid-js to
// its server build, where effects never run, so solid.test.ts starts this with
// `bun --conditions=browser`. Exits non-zero on any failure.
import assert from "node:assert/strict";
import { GlobalWindow } from "happy-dom";

const win = new GlobalWindow();
for (const k of ["document", "HTMLElement", "Element", "Node", "navigator"]) globalThis[k] = win[k];

const { createRoot, createSignal } = await import("solid-js");
const { BrookClient } = await import("../src/client.ts");
const { BrookMarkdown } = await import("../src/solid.tsx");

function fakeClient(text) {
  const listeners = new Set();
  let html = `<p>${text}</p>`;
  return {
    listeners,
    getSnapshot: () => [{ id: 1, kind: { type: "Paragraph" }, start: 0, end: 1, html, open: true, speculative: false }],
    subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    __noteRebuild() {},
    patch(next) {
      html = `<p>${next}</p>`;
      for (const fn of listeners) fn();
    },
  };
}

// What Solid's compiler emits for `<BrookMarkdown client={client()} … />`.
const a = fakeClient("a");
const b = fakeClient("b");
const [client, setClient] = createSignal(a);
const [virtualize, setVirtualize] = createSignal(false);
const [unrelated, setUnrelated] = createSignal(0);
const { host, dispose } = createRoot((dispose) => ({
  dispose,
  host: BrookMarkdown({
    get client() { return client(); },
    get virtualize() { return virtualize(); },
    batch: false,
    // Reads a signal while the renderer mounts, which must not become a dependency.
    components: { Paragraph: (p) => `${p.html}${unrelated()}` },
  }),
}));

const root = () => host.querySelector(".brook-md");
assert.equal(root().textContent, "a0");

const first = root();
for (let i = 0; i < 100; i++) a.patch(`token ${i}`);
setUnrelated(1);
assert.equal(root(), first, "token patches or an unrelated signal remounted");

setClient(b);
assert.equal(root().textContent, "b1", "the new client is not shown");
assert.equal(a.listeners.size, 0, "the old client is still subscribed");

const second = root();
setVirtualize(true);
assert.notEqual(root(), second, "an option change did not remount");

dispose();
assert.equal(root(), null);
assert.equal(b.listeners.size, 0);

// content: fed from the signal, mounted once, destroyed on cleanup.
const fed = [];
let destroyed = 0;
BrookClient.prototype.setContent = (text, opts) => void fed.push([text, opts.done]);
BrookClient.prototype.destroy = () => void destroyed++;
const [content, setContent] = createSignal("");
const [streaming, setStreaming] = createSignal(true);
const owned = createRoot((dispose) => ({
  dispose,
  host: BrookMarkdown({ get content() { return content(); }, get streaming() { return streaming(); } }),
}));
const mounted = owned.host.querySelector(".brook-md");
assert.ok(mounted);
for (const text of ["a", "ab", "abc"]) setContent(text);
setStreaming(false);
assert.deepEqual(fed, [["", false], ["a", false], ["ab", false], ["abc", false], ["abc", true]]);
assert.equal(owned.host.querySelector(".brook-md"), mounted);
owned.dispose();
assert.equal(destroyed, 1);

// Options written inline. Solid compiles a call or an array literal in JSX to a
// getter that builds a new value on every read, so reading one again remounts.
{
  const [text, setText] = createSignal("");
  const [forced, setForced] = createSignal(false);
  let policies = 0;
  const { host, dispose } = createRoot((dispose) => ({
    dispose,
    host: BrookMarkdown({
      get content() { return text(); },
      get urlTransform() { return policies++, (url) => url; },
      get decorators() { return [{ match: "x", replace: () => "y" }]; },
      // Depends on the content, but its value seldom changes.
      get virtualize() { return forced() || text().length > 1000; },
    }),
  }));
  const root = () => host.querySelector(".brook-md");
  const before = root();
  for (let i = 1; i <= 100; i++) setText("t".repeat(i));
  assert.equal(root(), before, "new content remounted the document");
  assert.equal(policies, 1, "new content read an unrelated option again");
  setForced(true);
  assert.notEqual(root(), before, "an option change did not remount in content mode");
  assert.equal(policies, 1, "changing one option read another again");
  dispose();
}

// client -> null keeps the last document; content arriving then takes over.
{
  const c = fakeClient("mine");
  const [client, setClient] = createSignal(c);
  const [text, setText] = createSignal(null);
  const { host, dispose } = createRoot((dispose) => ({
    dispose,
    host: BrookMarkdown({ get client() { return client(); }, get content() { return text(); } }),
  }));
  setClient(null);
  assert.equal(host.textContent, "mine");
  setText("x");
  assert.equal(host.textContent, "", "still showing the client that was taken away");
  assert.equal(c.listeners.size, 0);
  dispose();
}

assert.throws(() => createRoot(() => BrookMarkdown({})), /Pass `content`/);
console.log("ok");
