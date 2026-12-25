# brookmd Swift bindings (EXPERIMENTAL)

First-party Swift bindings for the brookmd streaming Markdown parser.
[uniffi](https://mozilla.github.io/uniffi-rs/) generates them from the
`crates/brookmd-ffi` crate.

You stream Markdown into a `BrookSession`, and it returns the JSON wire strings
defined in `crates/brookmd-core/WIRE.md` (contract v1.3.0). They are
byte-identical to the WASM/JS boundary.

Setting `wireDelta: true` on `BrookConfig` opts into the v1.2.0 wire delta mode
(WIRE.md §11): active re-emits arrive as verified `html_delta` splices, and total
emitted bytes are O(n). The default keeps v1 bytes.

> **Status: EXPERIMENTAL.** Not yet published to a registry. Prebuilt XCFramework
> zips (SPM `binaryTarget`-ready, with checksums) ship on each
> [GitHub release](https://github.com/siinghd/brookmd/releases).
>
> In CI, the bindings compile and pass the wire-golden XCTest suite against a
> locally built XCFramework (`bindings-build.yml`, macOS runner). The same suite
> runs on an iOS Simulator via `xcodebuild test` (`device-validate.yml`,
> ios-simulator slice). Only behavior on physical hardware is untested.

## What's here

| Path | What it is |
| --- | --- |
| `Package.swift` | SPM package `BrookMd`; iOS 13+, macOS 11+. |
| `Sources/BrookMd/brook_md_ffi.swift` | **Generated** uniffi Swift bindings. Do not hand-edit; regenerate. |
| `Tests/BrookMdTests/WireGoldenTests.swift` | XCTest wire goldens (byte-equality, block-data off + on). |
| `Frameworks/brook_md_ffi.xcframework` | Built by `scripts/build-xcframework.sh` (not committed). |
| `scripts/generate.sh` | Regenerates the Swift source (idempotent). |
| `scripts/build-xcframework.sh` | macOS-only; builds the iOS + iOS-sim + macOS slices into the XCFramework. |

## API

```swift
import BrookMd

let session = BrookSession()                        // library defaults
// or: BrookSession.newWithConfig(config: BrookConfig(gfmAlerts: true, blockData: true))

let patch = session.append(chunk: "# Hello\n\n")     // JSON Patch string (WIRE.md §2)
let tail  = session.finalize()                       // final JSON Patch
let doc   = session.allBlocks()                      // whole document as JSON Block[]
session.reset()                                      // reuse; ids restart at 0
```

`append` / `finalize` / `allBlocks` return the exact wire bytes. Decode them with
`JSONDecoder`. `BrookConfig` field defaults mirror the crate: `gfmAutolinks`,
`gfmAlerts`, `htmlAttributes` and `retainCommittedHtml` are **on**, and everything
else is off.

Since 0.32.0 `BrookConfig` also has these. They come last and have defaults, so
existing calls keep compiling:

| Field | Default | Meaning |
| --- | --- | --- |
| `cjkFriendly` | `false` | `**注意：**请` is bold, and a bare URL ends at `。`. |
| `footnoteIdPrefix` | `nil` | Goes into footnote ids (`"m1"` gives `fn-m1-1`), so that several documents can share a page. `[A-Za-z0-9_-]`, up to 64 characters. |
| `htmlAttributes` | `true` | `false`: tags allowed by `htmlAllowlist` render without attributes. |
| `retainCommittedHtml` | `true` | `false`: the parser drops each block's HTML once it is committed. A long stream keeps about half as much memory, but `allBlocks()` then returns committed blocks with an empty `html`. |

## Consuming

**In-repo, by path (today):** build the XCFramework, then add this package as a
local SPM dependency.

```sh
bindings/swift/scripts/build-xcframework.sh   # macOS + Xcode required
swift test --package-path bindings/swift
```

The `BrookMdRustFFI` binary target references the XCFramework by path
(`Frameworks/brook_md_ffi.xcframework`), so the XCFramework must exist before
`swift build` / `swift test`. CI builds it first. The generated Swift imports the
low-level C module `brook_md_ffiFFI`. The XCFramework provides that module via a
plain `module brook_md_ffiFFI` modulemap in each slice's `Headers/`.

**Future release plan (url + checksum):** a published package will replace the
path-based `binaryTarget` with

```swift
.binaryTarget(
    name: "BrookMdRustFFI",
    url: "https://…/brook_md_ffi.xcframework.zip",
    checksum: "…"   // swift package compute-checksum
)
```

SPM `url`-based consumption needs a `Package.swift` at a repository root.
Publishing will therefore use a GitHub release artifact (or a thin mirror repo)
that carries the zipped XCFramework and its checksum. Consuming the package by path
from inside the repo works today.

## Regenerating

```sh
bindings/swift/scripts/generate.sh
```

This runs the in-crate `uniffi-bindgen-swift` (pinned to `uniffi = "=0.31.0"`) and
writes `Sources/BrookMd/brook_md_ffi.swift`. Commit the diff. As a drift check, CI
regenerates the file and runs `git diff --exit-code` on it.

> Bindings are read from the release staticlib (`.a`), not the `.so`/`.dylib`. The
> release dynamic library is `strip = true`, which removes the uniffi metadata
> symbols the bindgen needs. The `.a` retains them.
