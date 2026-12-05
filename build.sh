#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

engine=../bookworm-engine
engine_ref=$(cat engine-revision)
if [[ ! -d "$engine/.git" ]]; then
  git init "$engine"
  git -C "$engine" remote add origin https://github.com/IanGor/bookworm-engine.git
  git -C "$engine" fetch --depth 1 origin "$engine_ref"
  git -C "$engine" checkout --detach FETCH_HEAD
fi
if [[ "$(git -C "$engine" rev-parse HEAD)" != "$engine_ref" ]]; then
  printf 'Для сборки нужен BookwormEngine %s в %s\n' "$engine_ref" "$engine" >&2
  exit 1
fi

cargo build --locked --release --target wasm32-unknown-unknown
stage=$(mktemp -d .dist.XXXXXX)
trap 'rm -rf "$stage"' EXIT
cp -R web/. "$stage/"
wasm-bindgen --target web --no-typescript --out-dir "$stage/engine" \
  target/wasm32-unknown-unknown/release/bookworm_web.wasm
mkdir "$stage/licenses"
cp "$engine/LICENSE" "$stage/licenses/BookwormEngine"
cp "$engine/NOTICE" "$engine/fonts/OFL-ptserif.txt" "$engine/fonts/OFL-liberation.txt" "$engine/fonts/OFL-charissil.txt" "$engine/fonts/OFL-literata.txt" "$stage/licenses/"
touch "$stage/.nojekyll"
chmod -R a+rX "$stage"
build_hash=$(cd "$stage" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)
sed -i "s/__BUILD__/$build_hash/" "$stage/sw.js" "$stage/index.html"
rm -rf dist
mv "$stage" dist
