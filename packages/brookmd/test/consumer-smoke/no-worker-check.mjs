// The packed tarball in a realm with no `Worker` and no page: the client must fall
// back to parsing in process, on the WASM embedded in the package.
import assert from "node:assert/strict";
import { BrookClient } from "brookmd/client";
import { createInProcessPool } from "brookmd/in-process";
import { parseToBlocks, initBrook } from "brookmd/server";

assert.equal(typeof globalThis.Worker, "undefined");
globalThis.fetch = () => assert.fail("nothing should be fetched");

const SOURCE = "# Hi\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- one\n- two\n";
const render = async (client) => {
  for (const ch of SOURCE) client.append(ch);
  client.finalize();
  await client.whenReady();
  await new Promise((r) => setTimeout(r, 0));
  return client.getSnapshot().map((b) => b.html);
};
const viaDefault = await render(new BrookClient());
const viaPool = await render(new BrookClient({ pool: createInProcessPool() }));
await initBrook();
const expected = parseToBlocks(SOURCE).map((b) => b.html);
assert.deepEqual(viaDefault, expected);
assert.deepEqual(viaPool, expected);
console.log("ok  - default pool and createInProcessPool render without a Worker");
