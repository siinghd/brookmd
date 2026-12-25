# Contributing

## Report a problem

Open an [issue](https://github.com/siinghd/brookmd/issues/new/choose) with the smallest
markdown that shows it. If the output is wrong only while text is arriving, say so and
give the pieces it arrived in. Security problems go through [SECURITY.md](SECURITY.md).

## Set up

You need:

- [Bun](https://bun.sh) and Node.js 22 or later
- [Rust](https://rustup.rs) stable, with `rustup target add wasm32-unknown-unknown`
- Rust nightly with its source, for the small WASM build:
  `rustup toolchain install nightly --profile minimal --component rust-src --target wasm32-unknown-unknown`
- [`wasm-pack`](https://rustwasm.github.io/wasm-pack/)

```bash
bun install
bun run build:wasm                            # Rust to packages/brookmd/src/wasm
cd packages/brookmd && node scripts/build.mjs # TypeScript to dist
```

The WASM and `dist` are not in git, so a fresh clone cannot run the tests before
`build:wasm`, and **you need it again after every change to the Rust core**. Without
nightly, `bun run build:wasm:stable` makes a larger file that behaves the same.

## Where things are

`crates/brookmd-core` parses markdown and writes HTML. `packages/brookmd` runs it in a
worker and puts the blocks on screen. [The table in the README](README.md#repository-layout)
lists the rest. The JSON between the two is described in
[WIRE.md](crates/brookmd-core/WIRE.md); native bindings depend on it, so a change there
needs a version change.

## Checks

CI runs these. Run the ones near your change.

| Command | Where | What |
|---|---|---|
| `cargo test --release` | `crates/brookmd-core` | parser, CommonMark and GFM suites |
| `cargo test --release --features perf_counters --test scaling` | `crates/brookmd-core` | work grows in proportion to the input |
| `cargo test --release` | `crates/brookmd-ffi`, `crates/brookmd-cabi` | native layers |
| `bun test` | `packages/brookmd` | client and renderers |
| `bunx tsc --noEmit -p tsconfig.json`, and `tsconfig.test.json` | `packages/brookmd` | types |
| `bunx tsc -p skills/brookmd/assets/examples/tsconfig.json` | root | agent skill examples |
| `node scripts/check-readme.mjs` | `packages/brookmd` | README examples, against `dist/`: build first |
| `node scripts/size.mjs` | `packages/brookmd` | size budget |
| `bun run test:ssr-cold`, `bun run test:consumer-smoke` | `packages/brookmd` | server import, packed tarball |
| `node web/delivery.smoke.mjs`, `node web/url-policy.smoke.mjs`, `node web/enhance.smoke.mjs` | root | Chromium |
| `bun run build:web` | root | demo site |

`node web/examples.smoke.mjs` runs the apps in `examples/` in Chromium. It installs
packages from npm, so CI does not run it; run it before a release.

Rules that a change has to keep:

- **Conformance does not go down**: 652 of 652 CommonMark 0.31 examples and 24 of 24 GFM
  examples, byte for byte.
- **Time stays linear**, for a document that arrives in one piece or in many.
- **A finished stream renders the same HTML as parsing the whole text at once.**
- **The package has no runtime dependencies.**
- **Untrusted text stays harmless.** Add a test with hostile input when you touch HTML or
  URLs.

If a size budget is exceeded on purpose, `node scripts/size.mjs --write` accepts the new
sizes and updates the README table.

## Generated files

Commit these after regenerating them; CI compares them:

- React Native bindings: `cargo build --release` in `crates/brookmd-ffi`, then
  `bun run ubrn:generate` in `packages/brookmd-react-native`
- Kotlin and Swift: `bash bindings/kotlin/scripts/generate.sh`, `bash bindings/swift/scripts/generate.sh`
- `web/public/llms-full.txt`, from the README and the agent skill: `node web/scripts/build-llms.mjs`
- `web/public/r/*.json`, from `web/registry`: `node web/scripts/build-registry.mjs`

`web/public/llms.txt` is a copy of `llms.txt`.

## Pull requests

- Commit subjects look like `fix(core): keep text that follows a closing $$`.
- A bug fix comes with a test that fails without it.
- User-visible changes get a line under "Unreleased" in
  [the changelog](packages/brookmd/CHANGELOG.md), and docs that they make wrong get
  corrected, `skills/brookmd` included.
- Do not change version numbers; that happens at release.
