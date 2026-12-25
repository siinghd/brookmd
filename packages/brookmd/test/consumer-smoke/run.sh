#!/usr/bin/env bash
# End-to-end consumer smoke test for brookmd's COMPILED dist.
#
# Proves the published artifact (not the raw source) works downstream:
#   1. build the real dist (scripts/build.mjs — self-asserts the dist contract)
#   2. pack it like a publish (npm pack honours files=["dist","README.md"])
#   3. extract the tarball into two throwaway consumers' node_modules + copy
#      React 18 into one and React 19 into the other, from the workspace
#   4. Node ESM, worker-free: resolve brookmd/server through the real exports map
#      and render (string + RSC) — no network — then, on React 19,
#      again under the `react-server` condition Server Components load with
#   5. Browser: Vite-build the in-repo consumer (web/src/brook-entry.ts imports
#      brookmd/element + /client + /styles.css) against the BUILT dist and assert
#      a SEPARATE worker chunk + a non-inlined .wasm asset survive
#
# Offline: react + vite already live in the workspace. No npm install.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PKG="$(cd "$HERE/../.." && pwd)"                 # packages/brookmd
ROOT="$(cd "$PKG/../.." && pwd)"                 # repo root
WEB="$ROOT/web"
WORK="$HERE/.work"

echo "== 1. build real dist =="
( cd "$PKG" && node scripts/build.mjs )

echo "== 2. pack the publishable tarball =="
rm -rf "$WORK"; mkdir -p "$WORK"
TGZ="$(cd "$PKG" && npm pack --silent --pack-destination "$WORK")"

# A throwaway consumer per React major, with the tarball extracted into its
# node_modules. The check script is COPIED in, next to a package.json: run from
# the package's own tree, `brookmd` would self-resolve to the workspace sources
# and `react` to the workspace's React, and the tarball would never be loaded.
make_consumer() { # <dir> <react alias> <react-dom alias>
  mkdir -p "$1/node_modules"
  tar -xzf "$WORK/$TGZ" -C "$1/node_modules"
  mv "$1/node_modules/package" "$1/node_modules/brookmd"
  # Copies, not links: Node resolves a link's own imports from its real path,
  # where the workspace store hands react-dom 19 the workspace's React 18.
  cp -rL "$PKG/node_modules/$2" "$1/node_modules/react"
  cp -rL "$PKG/node_modules/$3" "$1/node_modules/react-dom"
  echo '{ "private": true, "type": "module" }' > "$1/package.json"
  cp "$HERE/server-check.mjs" "$HERE/no-worker-check.mjs" "$1/"
}

echo "== 3. set up the React 18 and React 19 consumers =="
make_consumer "$WORK/react18" react react-dom
make_consumer "$WORK/react19" react-19 react-dom-19

echo "== 4. Node ESM worker-free server + RSC render =="
echo "-- React 18"
( cd "$WORK/react18" && node server-check.mjs )
echo "-- React 19"
( cd "$WORK/react19" && node server-check.mjs )
# React 19 only: stable React 18 throws on load under this condition.
echo "-- React 19, react-server condition"
( cd "$WORK/react19" && node --conditions=react-server server-check.mjs )

# Node has no `Worker`, so this is a component test's environment.
echo "-- no Worker: brookmd/client and /in-process parse on this thread"
( cd "$WORK/react19" && node no-worker-check.mjs )

echo "== 5. Vite-build the in-repo consumer against the built dist =="
( cd "$WEB" && ./node_modules/.bin/vite build --config vite.brook.config.ts >/dev/null 2>&1 )

echo "== 6. assert separate worker chunk + non-inlined wasm =="
node "$HERE/assert-vite-output.mjs" "$WEB/dist-brook"

rm -rf "$WORK"
echo
echo "ALL CONSUMER SMOKE CHECKS PASSED"
