# brookmd consumer smoke test

End-to-end proof that the **compiled `dist/`** (not the raw source) works
downstream. Run from anywhere:

```bash
bun run --cwd packages/brookmd test:consumer-smoke
# or: bash packages/brookmd/test/consumer-smoke/run.sh
```

It (1) builds the real dist via `scripts/build.mjs` (which self-asserts the dist
contract), (2) `npm pack`s it, (3) extracts the tarball into two throwaway
consumers, one with React 18 and one with React 19 copied from the workspace,
(4) resolves `brookmd/server` through the **real exports map** under Node native
ESM and renders (string + RSC, worker-free, wasm read off disk), and once more
on React 19 with `--conditions=react-server`, and renders with `brookmd/client`
where there is no `Worker`, then (5) Vite-builds the
in-repo consumer (`web/src/brook-entry.ts`) against the built dist and asserts a
**separate worker chunk** + a **non-inlined `.wasm`** asset survive, with the
embedded fallback only in on-demand chunks. Offline.
