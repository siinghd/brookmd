# brookmd-react-native

Streaming markdown for React Native. It parses markdown incrementally as tokens arrive and renders it with React Native primitives (`Text`, `View`, `ScrollView`, …).

The parser is [brookmd](https://github.com/siinghd/brookmd)'s Rust core, compiled to a native library. JavaScript reaches it over JSI (uniffi / [uniffi-bindgen-react-native](https://jhugman.github.io/uniffi-bindgen-react-native/)), with no bridge round-trips and no WebView.

> **Status: pre-release (0.1.x).** Before 1.0, APIs may still change. CI cannot cover behavior on physical devices.
>
> - Host tests that drive the real parser cover the JavaScript layer: the streaming shim, the client and the renderer.
> - CI validates the native layer end to end at app level, and is green on both platforms ([`.github/workflows/rn-e2e.yml`](../../.github/workflows/rn-e2e.yml)). A real RN 0.86 app ([`examples/rn-e2e`](../../examples/rn-e2e)) consumes this package, runs codegen in a real Gradle/CocoaPods release build, and links the CMake/JSI module against the Rust library. It then streams the wire goldens through the native parser on an x86_64 Android emulator (KVM) and an iOS simulator, and asserts byte-identical output. See [End-to-end validation](#end-to-end-validation).

New architecture only: you need React Native **≥ 0.76** with the new architecture (TurboModules) enabled.

## Install

```sh
npm install brookmd-react-native
# iOS:
cd ios && pod install
```

Your app must also install `uniffi-bindgen-react-native`, version-matched. It is a peer dependency that holds the C++ headers the native build compiles against:

```sh
npm install uniffi-bindgen-react-native@0.31.0-3
```

The other [uniffi-bindgen-react-native](https://jhugman.github.io/uniffi-bindgen-react-native/) package, `@ubjs/core`, is the JS runtime the generated bindings import. It is a regular dependency of this package, so it installs automatically.

You need no Babel or Metro configuration beyond React Native's defaults. The CI end-to-end app builds with exactly this setup.

## Quick start

```tsx
import { BrookMarkdown } from "brookmd-react-native";

export function Message({ text }: { text: string }) {
  // `content` is a controlled string — it grows in place as tokens arrive.
  return <BrookMarkdown content={text} />;
}
```

`<BrookMarkdown>` follows light/dark mode (via `useColorScheme`) and renders every block through the built-in component map. Nothing is ever injected as raw HTML.

## Streaming from an LLM

Create the client yourself and feed it deltas as they arrive:

```tsx
import { useEffect, useMemo } from "react";
import { BrookMarkdown, createBrookClient } from "brookmd-react-native";

function Chat({ stream }: { stream: AsyncIterable<string> }) {
  const client = useMemo(() => createBrookClient({ config: { blockData: true } }), []);

  useEffect(() => {
    (async () => {
      for await (const delta of stream) client.append(delta);
      client.finalize();
    })();
    return () => client.destroy();
  }, [client, stream]);

  return <BrookMarkdown client={client} />;
}
```

`createBrookClient()` returns a full brookmd `BrookClient`, so `append`, `finalize`, `setContent`, `pipeFrom`, `subscribe`, `getSnapshot`, `getMetrics`, and `reset` all work exactly as in the browser build. `pipeFrom` accepts a `Response`, a `ReadableStream<Uint8Array>`, or an `AsyncIterable<string>`.

## Configuration

Pass `config` to `<BrookMarkdown>` when it owns the client, or to `createBrookClient`. Omitted fields use the library defaults.

| Option | Default | Meaning |
| --- | --- | --- |
| `gfmAutolinks` | `true` | Bare `www.`/`http(s)`/`ftp`/email autolinks. |
| `gfmAlerts` | `true` | `> [!NOTE]` → tinted callout cards. |
| `gfmFootnotes` | `false` | `[^1]` references + footnote section. |
| `gfmMath` | `false` | `$…$` inline / `$$…$$` display math (rendered as LaTeX text). |
| `gfmTagfilter` | `false` | GFM disallowed-raw-HTML tag filter (only with `unsafeHtml`). |
| `dirAuto` | `false` | `dir="auto"` on block text (mixed LTR/RTL). |
| `a11y` | `false` | Accessibility markup (task-list labels, header scopes). |
| `unsafeHtml` | `false` | Pass raw HTML through. Never enable for untrusted input. |
| `componentTags` | — | Block custom-tag allowlist → `components[Tag]`. |
| `inlineComponentTags` | — | Inline custom-tag allowlist → `components[tag]`. |
| `htmlAllowlist` / `dropHtmlTags` | — | Engage the safe raw-HTML sanitizer. |
| `htmlAttributes` | `true` | `false`: the tags the sanitizer renders lose their attributes (since 0.32.0). |
| `cjkFriendly` | `false` | `**注意：**请` is bold, and a bare URL ends at `。` (since 0.32.0). |
| `footnoteIdPrefix` | — | Goes into footnote ids: `"m1"` gives `fn-m1-1` (since 0.32.0). |
| `retainCommittedHtml` | `true` here | `false`: the parser drops each block's HTML once the client has it, so a long stream uses less memory (since 0.32.0). |
| `blockData` | `true` here | Structured `kind.data` (table/heading/code/…) for custom renderers. |

`lenientLists`, `softBreaks`, `blockHtml` and `allowSchemes` work as in the [web package](../brookmd/README.md).

Options marked "since 0.32.0" (a `brookmd` version) need `brookmd-react-native` 0.1.11 or later. Earlier versions of the package ignore them.

After you upgrade this package, rebuild the app. Do not ship the new version as a JS-only (over-the-air) update: the JS and the native library must come from the same version. JS from 0.1.11 on an older native build (or the reverse) throws when it creates a parser, even when you set no options.

`<BrookMarkdown>` defaults `blockData` to `true` because RN renderers commonly build UI from the structured channel.

## Theming & overrides

```tsx
<BrookMarkdown
  content={text}
  colorScheme="dark"                       // force a scheme (default: useColorScheme)
  theme={{ link: "#7aa2f7", fontSize: 15 }} // partial theme override
  components={{                             // per-tag / per-kind overrides
    a: MyLink,
    Cite: MyCitationChip,                   // an inlineComponentTags tag
  }}
/>
```

- `theme` is a shallow merge over the resolved light/dark base (see `resolveTheme` / the `Theme` type).
- `components` keys are lowercase HTML tags (`a`, `code`, `table`, …) or capitalized block-kind / component-tag names. Values are RN components. They merge over the built-ins.
- For a fully custom primitive set, build the map yourself with `createComponents(primitives, theme)` and pass it as `components`, or bind a fresh component with `makeBrookMarkdown({ primitives, useColorScheme })`.

## How it works

```
your markdown deltas
      │  client.append(delta)
      ▼
BrookClient ──▶ createNativePool ──▶ NativeWorker (in-process)
                                        │  WorkerCore (brookmd's worker state machine)
                                        ▼
                                   BrookSession  (uniffi / JSI)  ──▶ brookmd-core (Rust)
                                        │  JSON wire patch (WIRE.md)
                                        ▼
                                   block store ──▶ <BrookMarkdown> ──▶ htmlToReact ──▶ RN primitives
```

The browser build runs each stream's parser in a Web Worker. React Native has no Worker, so `NativeWorker` wraps brookmd's `WorkerCore` (its message/readiness state machine) as a synchronous in-process transport. The `append`/`finalize` calls return the exact JSON wire strings documented in [`crates/brookmd-core/WIRE.md`](../../crates/brookmd-core/WIRE.md). They are byte-identical to the WASM boundary, so a native binding decodes the same bytes the JavaScript renderer does.

The session enables the contract-v1.2.0 wire delta mode (WIRE.md §11). A block that keeps growing crosses the JSI boundary as a verified `{keep, append}` splice instead of a full re-send, so total emitted bytes stay O(n) even for one giant streaming list or code fence. brookmd's shared client reconstructs full blocks before anything renders, so your code never sees the splices. Raw `BrookSession` consumers keep byte-identical v1 wire unless they opt in via `BrookConfig`.

The renderer is dependency-injected: `createComponents(primitives, theme)` maps every HTML tag the core emits onto an RN primitive. It respects RN's nesting rules: text-bearing tags become `Text`, structural tags become `View`/`ScrollView`, and inter-tag whitespace is dropped. No tag ever falls through to a raw HTML string.

## Build from source (native layer)

ubrn generates the bindings under `src/generated` + `cpp/generated` from `crates/brookmd-ffi`:

```sh
# Regenerate the TS + C++ bindings (from the built host library):
cargo build --release -p brookmd-ffi
npm run ubrn:generate

# Cross-compile the Rust crate for devices:
npm run build:android   # → android/src/main/jniLibs/<abi>/libbrook_md_ffi.so   (needs cargo-ndk + NDK r28+)
npm run build:ios       # → ios/BrookMdFfi.xcframework                          (needs macOS + Xcode)
```

`scripts/build-android.sh` builds `arm64-v8a`, `armeabi-v7a`, and `x86_64` with cargo-ndk (NDK r28+ for 16 KB page-size support). `scripts/build-ios.sh` builds the device slice plus both simulator arches, lipos the simulator slices, and assembles the XCFramework. If the required toolchain is absent, both fail early with a message that says what to do.

## End-to-end validation

[`examples/rn-e2e`](../../examples/rn-e2e) is a minimal RN 0.86 app fixture. It consumes this package (and its `brookmd` dependency) as `file:` deps, which is the realistic consumer path.

1. On mount, the app streams the wire-golden chunks through the on-device `BrookSession`. It asserts that every patch is byte-identical to the Rust core's goldens (`examples/rn-e2e/golden.ts`, copied from `crates/brookmd-ffi/tests/wire_golden.rs`).
2. It renders the same content through `<BrookMarkdown>`.
3. It reports success or failure to the CI host over an HTTP beacon, so the result is deterministic and does not depend on log capture.

`.github/workflows/rn-e2e.yml` runs it as a **must-pass release build on both platforms**: an x86_64 Android emulator (KVM) and an iOS simulator.

The fixture directly installs the ubrn runtime that the generated bindings import (`@ubjs/core@0.31.0-3`, pinned to the `uniffi-bindgen-react-native` version). A registry consumer gets the same resolution from this package's dependency on it. The fixture's `metro.config.js` wires the monorepo `file:` deps (watchFolders, `nodeModulesPaths`, and a forced single copy of `react`/`react-native`). You need none of that outside the monorepo.

To check JS resolution locally, run the commands below. This is the most useful check without a device, and it needs no Android SDK / Xcode:

```sh
# from the repo root: build brookmd's dist (the RN package imports brookmd/*)
bun install && bun run build:wasm:stable && (cd packages/brookmd && node scripts/build.mjs)

cd examples/rn-e2e
npm install
npx tsc --noEmit
npx react-native bundle --platform android --dev false --entry-file index.js --bundle-output /tmp/brook-e2e.bundle
```

A full device run needs the platform toolchains (NDK/emulator or Xcode/simulator); `rn-e2e.yml` is the reference. Build the native library into the package first (`npm run build:android` / `npm run build:ios` in `packages/brookmd-react-native`), then run `npm run android` / `npm run ios` from `examples/rn-e2e`.

## Public API

- `BrookMarkdown`: the RN component (`content` / `client` / `config` / `components` / `theme` / `colorScheme` / `blockData`).
- `useBrookMarkdown(client)`: subscribes to a client and returns its block list.
- `createBrookClient(options)`: returns a `BrookClient` backed by the native parser.
- `createNativePool({ makeParser? })` / `getDefaultNativePool()`: the native `BrookPool`.
- `createComponents(primitives, theme)` / `makeBrookMarkdown(deps)`: build a custom renderer.
- `resolveTheme(scheme, override?)` and the `Theme` type.
- Re-exports from brookmd: `BrookClient`, `BrookPool`, `htmlToReact`, `safeUrl`, and the `Block` / `Patch` / `ParserConfig` / `Components` types.

## License

MIT
