import { runWorker } from "./worker-shell";

// Resolve the WASM asset with the *web-standard* `new URL(asset,
// import.meta.url)` pattern (not Vite's `?url` suffix), so the package works in
// any bundler with asset-module support — Vite, webpack 5, Rollup, Parcel, and
// Next.js (Turbopack/webpack). wasm-bindgen's init() fetches a URL instance.
const wasmUrl = new URL("./wasm/brook_md_core_bg.wasm", import.meta.url);

runWorker(() => wasmUrl);
