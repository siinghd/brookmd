#!/usr/bin/env node
/**
 * Build `web/public/r/message-response.json`, which `npx shadcn add <its URL>` installs,
 * from the component in `web/registry/`. Part of the demo site's `prebuild`; also
 * `node web/scripts/build-registry.mjs`.
 *
 * It is reachable only after the site is deployed, and the component needs a brookmd
 * release that has `content` and `chatDefaults` (after 0.30.2). Release first.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(WEB, "public/r/message-response.json");

const item = {
  $schema: "https://ui.shadcn.com/schema/registry-item.json",
  name: "message-response",
  type: "registry:component",
  title: "Message response",
  description: "Renders one chat message as markdown while it is still arriving.",
  dependencies: ["brookmd"],
  files: [
    {
      path: "registry/message-response.tsx",
      type: "registry:component",
      target: "components/message-response.tsx",
      content: readFileSync(path.join(WEB, "registry/message-response.tsx"), "utf8"),
    },
  ],
  docs: "Pass the message as children: <MessageResponse streaming={isStreaming}>{text}</MessageResponse>. Images load only from your own origin until you list others in createUrlPolicy().",
};

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(item, null, 2)}\n`);
console.log(`registry: ${path.relative(WEB, OUT)}`);
