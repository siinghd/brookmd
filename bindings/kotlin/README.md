# brookmd Kotlin bindings (EXPERIMENTAL)

First-party Kotlin/Android bindings for the brookmd streaming Markdown parser.
[uniffi](https://mozilla.github.io/uniffi-rs/) generates them from the
`crates/brookmd-ffi` crate.

You stream Markdown into a `BrookSession`, and it returns the JSON wire strings
defined in `crates/brookmd-core/WIRE.md` (contract v1.3.0). They are
byte-identical to the WASM/JS boundary.

`BrookConfig(wireDelta = true)` opts into the v1.2.0 wire delta mode (WIRE.md
§11): active re-emits arrive as verified `html_delta` splices, and total emitted
bytes are O(n). The default keeps v1 bytes.

> **Status: EXPERIMENTAL.** **Not published** to Maven yet. Prebuilt `.so`
> bundles ship on each [GitHub release](https://github.com/siinghd/brookmd/releases).
>
> In CI, the generated bindings compile and pass the wire-golden smoke tests on
> the JVM host (`bindings-build.yml`). The same goldens and code also pass as an
> instrumented test on an Android emulator (x86_64), loaded via JNA in an Android
> runtime (`device-validate.yml`). Only behavior on physical hardware is untested.

## What's here

| Path | What it is |
| --- | --- |
| `brookmd/` | `com.android.library` module (`io.github.siinghd.brookmd`, `minSdk 24`). Packages the generated `.kt` plus per-ABI `jniLibs/<abi>/libbrook_md_ffi.so`. JNA `@aar` runtime dep. |
| `brookmd/src/main/kotlin/io/github/siinghd/brookmd/brook_md_ffi.kt` | **Generated** uniffi bindings. Do not hand-edit; regenerate. |
| `host-test/` | Standalone `kotlin("jvm")` build. Compiles the same generated `.kt` (via a `srcDir` reference) and runs the wire goldens against the host `.so` using the plain JNA jar. |
| `scripts/generate.sh` | Regenerates the bindings from the FFI crate (idempotent). |

The two Gradle builds are deliberately decoupled. The JVM host test needs neither
the Android Gradle Plugin nor an Android SDK, so a broken or absent Android
toolchain can never mask a wire regression.

## API

```kotlin
import io.github.siinghd.brookmd.BrookSession
import io.github.siinghd.brookmd.BrookConfig

val session = BrookSession()                    // library defaults
// or: BrookSession.newWithConfig(BrookConfig(gfmAlerts = true, blockData = true))

val patch = session.append("# Hello\n\n")       // JSON Patch string (WIRE.md §2)
val tail  = session.finalize()                  // final JSON Patch
val doc   = session.allBlocks()                 // whole document as JSON Block[]
session.reset()                                 // reuse the session, ids restart at 0
```

`append` / `finalize` / `allBlocks` return the exact wire bytes. Decode them with
any JSON parser. `BrookConfig` field defaults mirror the crate: `gfmAutolinks`,
`gfmAlerts`, `htmlAttributes` and `retainCommittedHtml` are **on**, and everything
else is off.

Since 0.32.0 `BrookConfig` also has these. They come last and have defaults, so
existing calls keep compiling:

| Field | Default | Meaning |
| --- | --- | --- |
| `cjkFriendly` | `false` | `**注意：**请` is bold, and a bare URL ends at `。`. |
| `footnoteIdPrefix` | `null` | Goes into footnote ids (`"m1"` gives `fn-m1-1`), so that several documents can share a page. `[A-Za-z0-9_-]`, up to 64 characters. |
| `htmlAttributes` | `true` | `false`: tags allowed by `htmlAllowlist` render without attributes. |
| `retainCommittedHtml` | `true` | `false`: the parser drops each block's HTML once it is committed. A long stream keeps about half as much memory, but `allBlocks()` then returns committed blocks with an empty `html`. |

## Consuming

**As source (today):** depend on the `brookmd` module in a composite/settings
`includeBuild`, and supply `libbrook_md_ffi.so` per ABI under
`brookmd/src/main/jniLibs/<abi>/`. Build the `.so` files with the RN package's
`scripts/build-android.sh`, which cross-compiles the same crate with the NDK.

**As an AAR:** stage the `.so` files, then run `gradle -p brookmd assembleRelease`.
The resulting AAR bundles the bindings, the JNA `@aar`, and the native libraries.

**Not on Maven yet.** Publishing will follow once the bindings are
device-validated.

### JNA note

uniffi's generated Kotlin uses JNA (`Native.register(..., "brook_md_ffi")`).

- On Android, the `net.java.dev.jna:jna:5.14.0@aar` classifier is required, because
  it ships the JNI dispatch libraries.
- For the plain JVM host test, use the normal jar (`net.java.dev.jna:jna:5.14.0`)
  and point JNA at the library directory with
  `-Djna.library.path=<dir containing libbrook_md_ffi.so>`.

## Regenerating

```sh
bindings/kotlin/scripts/generate.sh
```

This builds the crate's release staticlib, runs the in-crate `uniffi-bindgen`, and
writes `brookmd/src/main/kotlin/io/github/siinghd/brookmd/brook_md_ffi.kt`. The
bindgen is pinned to `uniffi = "=0.31.0"`, because an external bindgen of another
version produces incompatible bindings.

Commit the diff. As a drift check, CI regenerates the file and runs
`git diff --exit-code` on it.

> Bindings are read from the release staticlib (`.a`), not the `.so`. The release
> `.so` is `strip = true`, which removes the uniffi metadata symbols the bindgen
> needs. The `.a` retains them.

## Running the host test locally

```sh
# 1. build the host native library
( cd crates/brookmd-ffi && cargo build --release )
# 2. run the JVM golden test against it (needs a JDK + Gradle)
gradle -p bindings/kotlin/host-test test \
  -Djna.library.path="$PWD/crates/brookmd-ffi/target/release"
```

> The pinned Gradle/AGP/Kotlin versions target a modern toolchain. If they clash
> with your Gradle, adjust them in the `build.gradle.kts` files.
