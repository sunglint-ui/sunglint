#!/bin/sh
set -eu

vulkan="${SUNGLINT_HAL_VULKAN:-0}"
if [ "${1:-}" = "--vulkan" ]; then
  vulkan=1
  shift
fi

root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
target="${1:-$(rustc -vV | awk '/^host:/ {print $2}')}"
manifest="${2:-}"
features=""

case "$target" in
  *-apple-darwin)
    host=macos
    if [ "$vulkan" = 1 ]; then
      name=vulkan
      features="--features vulkan"
      build="$root/packages/native/target/unified-hal-vulkan"
    else
      name=metal
      build="$root/packages/native/target/unified-hal"
    fi
    ;;
  *-windows-gnullvm|*-windows-msvc)
    host=windows
    if [ "$vulkan" = 1 ]; then
      name=vulkan
      features="--features vulkan"
      build="$root/packages/native/target/unified-hal-windows-vulkan"
    else
      name=d3d12
      build="$root/packages/native/target/unified-hal-windows"
    fi
    ;;
  *-linux-*)
    host=""
    name=vulkan
    build="$root/packages/native/target/unified-hal-linux"
    ;;
  *)
    printf 'Unsupported HAL target %s\n' "$target" >&2
    exit 1
    ;;
esac

shader_target="$name"
if [ "$name" = d3d12 ]; then
  shader_target=dx12
fi
shader_build="${SUNGLINT_NATIVE_BUILD:-$root/dist/.native-build}"
export SUNGLINT_HAL_SHADERS="$build/shaders"
if [ -n "$manifest" ]; then
  bun packages/native/scripts/prepare-hal-shaders.ts "$shader_target" "$SUNGLINT_HAL_SHADERS" "$shader_build" "$manifest"
else
  bun packages/native/scripts/prepare-hal-shaders.ts "$shader_target" "$SUNGLINT_HAL_SHADERS" "$shader_build"
fi

cargo_target_dir="$shader_build/rust-target"

case "$target" in
  *-apple-darwin)
    # shellcheck disable=SC2086
    cargo rustc --locked --manifest-path "$root/Cargo.toml" --package sunglint-hal \
      --target-dir "$cargo_target_dir" --release --lib --target "$target" $features -- \
      -C strip=none -C link-arg=-Wl,-S -C "link-arg=-Wl,-install_name,@loader_path/$name.node"
    library="$cargo_target_dir/$target/release/libsunglint_hal.dylib"
    ;;
  *-windows-gnullvm|*-windows-msvc)
    cpu="${target%%-*}"
    linker_var="CARGO_TARGET_$(printf '%s' "$target" | tr '[:lower:]-' '[:upper:]_')_LINKER"
    if [ -z "$(eval "printf '%s' \"\${$linker_var:-}\"")" ]; then
      for candidate in "$root"/dist/.native-build/windows-cross/llvm-mingw-*/bin/"$cpu"-w64-mingw32-clang; do
        if [ -x "$candidate" ]; then
          export "$linker_var=$candidate"
          break
        fi
      done
    fi
    # shellcheck disable=SC2086
    cargo rustc --locked --manifest-path "$root/Cargo.toml" --package sunglint-hal \
      --target-dir "$cargo_target_dir" --release --lib --target "$target" $features -- \
      -C target-feature=+crt-static
    library="$cargo_target_dir/$target/release/sunglint_hal.dll"
    ;;
  *-linux-*)
    cargo rustc --locked --manifest-path "$root/Cargo.toml" --package sunglint-hal \
      --target-dir "$cargo_target_dir" --release --lib --target "$target"
    library="$cargo_target_dir/$target/release/libsunglint_hal.so"
    ;;
esac

mkdir -p "$build/native"
cp "$library" "$build/native/$name.node"
# Linux has no window addon to build next to, so tests and tools load this one from dist.
if [ -z "$host" ]; then
  mkdir -p "$root/packages/native/dist"
  cp "$library" "$root/packages/native/dist/$name.node.tmp"
  mv "$root/packages/native/dist/$name.node.tmp" "$root/packages/native/dist/$name.node"
fi
if [ -n "$host" ] && [ -f "$root/packages/native/dist/$host.node" ] && [ "$(rustc -vV | awk '/^host:/ {print $2}')" = "$target" ]; then
  cp "$root/packages/native/dist/$host.node" "$build/native/$host.node"
fi
printf '%s\n' "$build/native/$name.node"
