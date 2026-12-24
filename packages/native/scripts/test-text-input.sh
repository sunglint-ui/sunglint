#!/bin/sh
set -eu
cd "$(dirname "$0")"

build_dir="$(cd ../../.. && pwd)/dist/.native-build"
MACOSX_DEPLOYMENT_TARGET=14.0 CARGO_TARGET_DIR="$build_dir/rust-target" \
  cargo test --locked --manifest-path ../../../Cargo.toml --package sunglint-macos --test text-input
