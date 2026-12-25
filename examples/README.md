# Examples

Three small apps you can copy. None needs an API key: each streams a canned answer.

| Folder | What it shows |
| --- | --- |
| [`html`](html) | One HTML file and a CDN `<script>`: the `<brook-markdown>` element, fed by hand. |
| [`vite-react-chat`](vite-react-chat) | A React chat: an event-stream endpoint, `textDeltas`, a Stop button, Tailwind and a `.dark` toggle. |
| [`next-app-router`](next-app-router) | Next.js: saved messages rendered on the server, live ones in the browser. |

They use features added after brookmd 0.30.2, so they need a later release. Until it is
on npm, install a tarball built from this repo:

```bash
bun install && bun run build:wasm
cd packages/brookmd && node scripts/build.mjs && npm pack
cd ../../examples/vite-react-chat && npm install ../../packages/brookmd/brookmd-*.tgz
```

`html` loads its two files from jsDelivr. Before the release, serve
`packages/brookmd/dist` yourself and change the two URLs.

To run the other two:

```bash
npm install
npm run dev
```

`rn-e2e` is the React Native end-to-end test app, not an example to copy.

The apps are not part of the workspace, so their dependencies stay out of `bun.lock`.
`node web/examples.smoke.mjs` installs, builds and runs all three in Chromium against a
packed tarball.
