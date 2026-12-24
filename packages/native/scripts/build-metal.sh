#!/bin/sh
set -eu
caller_dir="$PWD"
native_dir=$(cd "$(dirname "$0")/.." && pwd)
cd "$native_dir"

if [ "$(uname -s)" != Darwin ]; then
  printf '%s\n' 'Building the macOS native addons requires macOS.' >&2
  exit 1
fi

js="${SUNGLINT_JS_RUNTIME:-$(command -v bun || command -v node)}"
manifest="${1:-}"
if [ -n "$manifest" ] && [ "${manifest#/}" = "$manifest" ]; then
  manifest="$caller_dir/$manifest"
fi

build_dir="${SUNGLINT_NATIVE_BUILD:-$(cd ../.. && pwd)/dist/.native-build}"
output="${SUNGLINT_NATIVE_OUTPUT:-dist}"
mkdir -p "$output" "$build_dir"
scratch_dir=$(mktemp -d "$build_dir/metal.XXXXXX")
trap 'rm -rf "$scratch_dir"' EXIT

if [ -n "$manifest" ]; then
  "$js" scripts/run-hal-shaders.mjs metal "$scratch_dir" "$build_dir" "$manifest"
else
  "$js" scripts/run-hal-shaders.mjs metal "$scratch_dir" "$build_dir"
fi

# Strip debug info at link time to preserve __LINKEDIT alignment (rust-lang/rust#157750).
root_manifest=$(cd ../.. && pwd)/Cargo.toml
SUNGLINT_HAL_SHADERS="$scratch_dir" \
  CARGO_TARGET_DIR="$build_dir/rust-target" \
  cargo rustc --locked --manifest-path "$root_manifest" --package sunglint-hal --release --lib -- \
  -C strip=none -C link-arg=-Wl,-S -C "link-arg=-Wl,-install_name,@loader_path/metal.node"
cp "$build_dir/rust-target/release/libsunglint_hal.dylib" "$scratch_dir/metal.node"

MACOSX_DEPLOYMENT_TARGET=14.0 \
  CARGO_TARGET_DIR="$build_dir/rust-target" \
  cargo rustc --locked --manifest-path "$root_manifest" --release --package sunglint-macos -- \
  -C strip=none -C link-arg=-Wl,-S -C "link-arg=-Wl,-install_name,@loader_path/macos.node"
cp "$build_dir/rust-target/release/libsunglint_macos.dylib" "$scratch_dir/macos.node"

"$js" -e '
  const { resolve } = require("node:path")
  for (const [file, method] of [["metal.node", "createOffscreen"], ["macos.node", "initApp"]]) {
    const path = resolve(process.argv[1], file)
    if (typeof require(path)[method] !== "function") throw new Error("Missing " + method + " in " + path)
  }
' "$scratch_dir"

mv "$scratch_dir/metal.node" "$output/metal.node"
mv "$scratch_dir/macos.node" "$output/macos.node"
