# brookmd

[![npm](https://img.shields.io/npm/v/brookmd.svg)](https://www.npmjs.com/package/brookmd)
[![CI](https://github.com/siinghd/brookmd/actions/workflows/ci.yml/badge.svg)](https://github.com/siinghd/brookmd/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/brookmd.svg)](LICENSE)

brookmd renders markdown while it is still arriving. It is for apps that show LLM
output as it streams, and it runs on the web, mobile and desktop.

- In the browser, you give each LLM stream a `BrookClient`. Parsing runs off the main
  thread and the page updates block by block, so many streams can render at once without
  blocking the UI.
- The parser is one Rust core. It parses incrementally, and it provisionally closes
  constructs that are still open mid-stream. Block identities are stable, so unchanged
  blocks never re-reconcile.
- The core is compiled to WASM for the web and to native libraries for mobile and
  desktop. Every boundary emits the same versioned JSON wire, byte-for-byte.
- It passes 100% of CommonMark 0.31 and GFM: 652/652 and 24/24, byte-exact against the
  reference renderers.

[Live demo](https://md.hsingh.app/) · [Full docs &amp; API](packages/brookmd/README.md) · [Changelog](packages/brookmd/CHANGELOG.md)

```bash
npm i brookmd
```

```tsx
import { BrookMarkdown, chatDefaults } from "brookmd/react";
import "brookmd/styles.css";

// A message your app already holds as a growing string:
<BrookMarkdown content={text} streaming={isStreaming} config={chatDefaults} />

// …or a fetch() Response, a ReadableStream or an AsyncIterable<string>:
<BrookMarkdown stream={response} config={chatDefaults} />
```

The [package README](packages/brookmd/README.md#quick-start) has a complete example for
React, Vue, Svelte, Solid and plain HTML. [`examples/`](examples) has whole apps: a React
chat on Vite, a Next.js App Router app and a single HTML file. None needs an API key.

## Agent skill

This command teaches your coding agent brookmd. The skill covers setup, framework
bindings, `components` overrides, math, highlighting, security, styling and
troubleshooting, with typechecked examples:

```bash
npx skills add siinghd/brookmd        # installs into every detected agent
npx skills add siinghd/brookmd -a claude-code   # …or pick one
```

In Claude Code you can install it as a plugin instead:

```
/plugin marketplace add siinghd/brookmd
/plugin install brookmd@brookmd
```

Agents that read the repo or the site directly can start from [`llms.txt`](llms.txt). It
is also served at [md.hsingh.app/llms.txt](https://md.hsingh.app/llms.txt). The whole
documentation set is in one file at
[md.hsingh.app/llms-full.txt](https://md.hsingh.app/llms-full.txt).

## Highlights

- **Off the main thread.** Streams share a small pool of Web Workers. On each token the
  parser re-parses only the active tail. Patches cross the worker boundary as verified
  splices, so emitted bytes stay O(n) even for one giant growing block (wire delta mode,
  contract v1.2.0). An open code block is highlighted as it grows. Math and diagrams wait
  until their block closes.
- **SSR-safe.** React, Vue, Solid and Svelte all import and `renderToString` cleanly on
  the server. The worker is created lazily on the client.
- **Structured `block.data` channel** (opt-in, default off). Tables, headings, code, math
  and lists are exposed as typed, streaming data on `block.kind.data`. You can build
  toolbars (sort/filter/CSV), tables of contents, charts and copy buttons from it without
  re-parsing HTML or walking an AST.
- **Renderers.** On the web: React, Vue 3, Svelte (4 & 5), Solid, a framework-agnostic
  `<brook-markdown>` Web Component and a vanilla DOM mount. Over the native core: a React
  Native renderer and Swift/Kotlin/Flutter bindings (experimental, see
  [Platforms](#platforms)).
- **Chat extras, each a separate import.** LLM event-stream decoding and even pacing
  (`brookmd/stream`), KaTeX, Mermaid and table buttons (`brookmd/enhance`), and
  `createUrlPolicy` to limit where images and links may point.
- **Zero runtime dependencies.** The whole engine is one WASM binary plus a small
  TypeScript client.

The [package README](packages/brookmd/README.md) has the full API, per-stream config,
framework bindings, security model and scaling helpers (`virtualize`, `stickToBottom`).

## Repository layout

| Path | What |
|------|------|
| [`packages/brookmd`](packages/brookmd) | The published npm package: TS client, renderers and the full docs. |
| [`crates/brookmd-core`](crates/brookmd-core) | The Rust parser/renderer, published to [crates.io](https://crates.io/crates/brookmd-core) and compiled to WASM for the npm package. Emits the versioned JSON [wire contract](crates/brookmd-core/WIRE.md). |
| [`crates/brookmd-ffi`](crates/brookmd-ffi) | uniffi wrapper over the core for native targets (React Native, Swift, Kotlin). |
| [`crates/brookmd-cabi`](crates/brookmd-cabi) | Plain C-ABI wrapper (Dart/Flutter and any C FFI consumer). |
| [`packages/brookmd-react-native`](packages/brookmd-react-native) | React Native renderer over the native core, published as [`brookmd-react-native`](https://www.npmjs.com/package/brookmd-react-native) (experimental). |
| [`packages/brookmd-flutter`](packages/brookmd-flutter) | Flutter/Dart scaffold over the C ABI (experimental). |
| [`bindings/kotlin`](bindings/kotlin) | Kotlin/Android bindings (experimental). |
| [`bindings/swift`](bindings/swift) | Swift package (iOS + macOS) bindings (experimental). |
| [`examples`](examples) | Complete apps that use the package from npm. |
| [`web`](web) | The live demo / playground ([md.hsingh.app](https://md.hsingh.app/)). |

## Platforms

The same Rust core streams the same versioned JSON wire
([WIRE.md](crates/brookmd-core/WIRE.md)) across every boundary. Golden tests
pin every binding to byte-identical output.

| Platform | Use | Status |
|----------|-----|--------|
| Browser / Node / SSR | [`brookmd`](https://www.npmjs.com/package/brookmd) on npm (React, Vue, Svelte, Solid, Web Component, DOM, server) | Stable. Published. |
| Rust | [`brookmd-core`](https://crates.io/crates/brookmd-core) on crates.io | Stable. Published. |
| React Native (iOS + Android) | [`brookmd-react-native`](https://www.npmjs.com/package/brookmd-react-native) on npm: native parser via JSI, RN renderer | Experimental. Published. App-level e2e runs on an Android emulator and an iOS simulator in CI; physical-device validation is pending. |
| iOS / macOS (Swift) | [`bindings/swift`](bindings/swift): SPM package `BrookMd` over an XCFramework | Experimental. CI-built. Goldens pass on an iOS Simulator. Not yet on a registry. |
| Android (Kotlin) | [`bindings/kotlin`](bindings/kotlin): Android library + uniffi bindings | Experimental. CI-built. Instrumented goldens pass on an Android emulator. Not yet on Maven. |
| Flutter / Dart | [`packages/brookmd-flutter`](packages/brookmd-flutter) over the C ABI | Experimental. Scaffold. |
| Anything with a C FFI | [`crates/brookmd-cabi`](crates/brookmd-cabi) + `include/brook_md.h` | Experimental. Tested on host. |

CI prebuilds the Swift/Kotlin/C-ABI bindings and ships them as checksummed
[release assets](https://github.com/siinghd/brookmd/releases): Android `.so` per ABI, and
Apple XCFrameworks with iOS + macOS slices. The React Native package vendors its
binaries in the npm tarball.

**What each layer gets.** Everything in the Rust core is identical on all platforms
above: byte-exact CommonMark/GFM output, the streaming caches and O(new-bytes)
guarantees, the sanitizers, and the `ParserConfig` features. There is one exception. The
Flutter scaffold does not expose `cjkFriendly`, `footnoteIdPrefix`, `htmlAttributes` and
`retainCommittedHtml` yet (the other native bindings do, since 0.32.0).

The client-layer optimizations live in the npm package's TS/renderer layer and are
**web-path only**:

- streaming syntax highlighting
- incremental DOM application
- `hydrate()` instant reopen
- the `retainCommittedHtml` memory default (native bindings consume `allBlocks()` and
  keep full retention by default)

Native hosts render the wire themselves, so their own renderer layer has to provide
these.

## Development

```bash
bun install
bun run build:wasm        # compile the Rust core → WASM
cd packages/brookmd && bun test
```

[CONTRIBUTING.md](CONTRIBUTING.md) lists the toolchains and every check. Report security
problems as [SECURITY.md](SECURITY.md) describes, not in a public issue.

CI enforces:

- The conformance floors: 652/652 CommonMark 0.31 and 24/24 GFM. Output must be
  byte-exact, not merely structurally normalized. These are the harnesses' default floors
  (`CMARK_MIN_EXACT` / `GFM_MIN_EXACT`), and the workflows also pin them explicitly.
- The JS test suite.
- A fresh-process SSR cold-import check.
- That the published tarball ships the WASM.

The only differences from the reference output are deliberate brookmd choices. A
documented `canonicalize` step folds them on **both** sides before the byte comparison,
so it can never hide a structural divergence. They are:

- the security-only `target="_blank" rel="noopener noreferrer nofollow"` on links
- `data-lang` on code blocks
- HTML5 void elements (`<br>`) where the spec prints XHTML (`<br />`)
- the modern `style="text-align:…"` in place of GFM's deprecated `align="…"`

## License

[MIT](LICENSE)
