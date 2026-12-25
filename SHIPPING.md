# Shipping brookmd

The steps that need the owner's accounts. Nothing here runs by itself except what a
pushed tag starts.

A tag `vX.Y.Z` runs `publish.yml` (npm `brookmd`, and the GitHub Release from the
changelog section) and `publish-crate.yml` (crates.io `brookmd-core`). A tag `rn-vX.Y.Z`
runs `publish-rn.yml`. All three use trusted publishing, so there are no tokens to paste,
and each skips a version that is already published.

## Release checklist

Work through it in this order: the demo site, the CDN snippets, the examples and the
registry item all need the package to be on npm first.

### 1. Once, before the next release

- [ ] Turn on private vulnerability reporting: repository **Settings**, **Advanced
      Security**, **Private vulnerability reporting**. `SECURITY.md` and the issue forms
      send people there, and it was off when they were written.

### 2. Versions

- [ ] `packages/brookmd/package.json`. Changed defaults or output make it a minor version.
- [ ] `crates/brookmd-core/Cargo.toml` when the core changed, then `cargo update -p brookmd-core`
      in `crates/brookmd-core`, `crates/brookmd-ffi` and `crates/brookmd-cabi` for their lock files.
- [ ] `packages/brookmd-react-native/package.json`: its version, and its `brookmd` range.
      `^0.30.0` does not accept 0.31.0. Then `bun install` for `bun.lock`.
- [ ] `version` in `.claude-plugin/marketplace.json` (twice) and `skills/.claude-plugin/plugin.json`.
- [ ] "Covered releases" in `crates/brookmd-core/WIRE.md`.
- [ ] `packages/brookmd/CHANGELOG.md`: rename "Unreleased" to `X.Y.Z — date`. The first
      bold phrase becomes the title of the GitHub Release.
- [ ] Remove the "after 0.30.2" notes, and the **New** labels in the agent skill that they
      explain: `rg -i '0\.30\.2|\*\*new\b' -g '!CHANGELOG.md' -g '!web/public'`. When it finds
      only the version fields, nothing is left.
- [ ] `node web/scripts/build-llms.mjs`.

### 3. Check

- [ ] CI is green on `main`.
- [ ] `bun run build:wasm`, the package build, then `node web/examples.smoke.mjs`.
- [ ] Dry runs: `publish.yml` and `publish-crate.yml` from the Actions tab with `dry_run`.

### 4. Publish

- [ ] `git tag vX.Y.Z && git push origin vX.Y.Z`
- [ ] `git tag rn-vX.Y.Z && git push origin rn-vX.Y.Z`, after `brookmd` is on npm.
- [ ] `npm view brookmd version`, and open
      `https://cdn.jsdelivr.net/npm/brookmd/dist/standalone.js`. jsDelivr can keep the old
      "latest" for some hours; a URL with the version works at once.
- [ ] Try `examples/html/index.html` and a fresh `npm install` in the other two examples.
- [ ] Look at the package on Socket. It now has a minified file (`standalone.js`) and
      base64 copies of the WASM, which may raise alerts. `socket.yml` explains them.

### 5. Deploy the site

- [ ] `bun run deploy` builds everything and copies `web/dist` to the web root. Read the
      command first: it deletes what is there and uses `sudo`.
- [ ] Open the demo, `/llms.txt`, `/llms-full.txt` and `/r/message-response.json`.
- [ ] If you serve `web/dist-brook` anywhere, copy the whole folder. It has more files than
      before, `sse.js` among them.

### 6. The shadcn registry item

- [ ] After the deploy, in a scratch app:
      `npx shadcn@latest add https://md.hsingh.app/r/message-response.json`.
- [ ] Only then put that command in the README. It is not documented there yet, because
      it does not work before the deploy.
- [ ] Listing it in a public directory of registries is your call; nothing was submitted.

## Distribution notes

The package is **compiled, non-minified ESM**: `exports` points at `dist/*.js` with
`.d.ts` files beside them and `dist/wasm/`. No `.ts` or `.tsx` ships, so Next.js needs no
`transpilePackages`.

The worker and the WASM use the standard `new URL(asset, import.meta.url)` pattern, so
they resolve in any bundler that supports it.

Where that worker cannot start (the package loaded from another origin, a CDN or
bundler that moved the file, Vite's pre-bundled dependencies), `resilient-worker.ts`
imports a copy embedded in the package (`dist/embedded.js` + the base64 WASM) and
starts it from a Blob URL; with no `Worker` at all it parses in process. The normal path
stays a plain worker file, which needs no `blob:` in a Content-Security-Policy. The
fallback must stay behind a dynamic import: the build and the consumer smoke test both
fail if a normal entry reaches it statically. `node web/delivery.smoke.mjs` checks each of
these cases in Chromium, in CI too.

A bundler that does not split code (esbuild without `--splitting`) puts that copy in
the app's one file, about 135 KB gzip more. This is deliberate: such a build has no
worker file, so without the copy it would render nothing. Where a page needs the copy
and its download fails, Chromium does not request it again until a reload.

Two generated files are minified. `dist/standalone.js` is a bundle: everything in one
module for a `<script type="module">` tag, and what `unpkg` / `jsdelivr` serve by default.
`dist/embedded.js` holds the worker as minified text, and is loaded only when the worker
file cannot start.

`node packages/brookmd/scripts/size.mjs` compares every entry with `size-budget.json`.
