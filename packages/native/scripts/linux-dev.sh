#!/usr/bin/env bash
# Build, run and inspect Sunglint on a Linux desktop. Works in a local terminal and over SSH.
set -euo pipefail

usage() {
  cat <<'TEXT'
linux-dev.sh build                      build the native addons with debug symbols
linux-dev.sh check COMMAND...           run with Vulkan validation; fail if it reports anything
linux-dev.sh soft COMMAND...            run on the software Vulkan driver instead of the GPU
linux-dev.sh profile COMMAND...         record a CPU profile; view it with: samply import FILE

linux-dev.sh screen on [1280x800] [1]   add a virtual Hyprland screen (size, scale)
linux-dev.sh run COMMAND...             open a window on the virtual screen; prints its log path
linux-dev.sh shot [FILE.png]            capture the virtual screen
linux-dev.sh screen off                 remove the virtual screen
linux-dev.sh weston COMMAND...          run in a separate, invisible Weston session
linux-dev.sh nested COMMAND...          run in a second Hyprland on the virtual screen, whose mouse and
                                        keyboard are separate from yours
TEXT
}

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
out="$root/dist/linux-dev"
screen=SUNGLINT
mkdir -p "$out"

# An SSH shell does not know about the desktop session, so look it up.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
hypr() {
  if [ -z "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]; then
    # The oldest one alive is the desktop. Later ones are nested in it.
    HYPRLAND_INSTANCE_SIGNATURE=$(hyprctl instances -j | bun -e '
      const instances = await Bun.stdin.json()
      console.log(instances.sort((a, b) => a.time - b.time)[0]?.instance ?? "")')
    export HYPRLAND_INSTANCE_SIGNATURE
  fi
  [ -n "$HYPRLAND_INSTANCE_SIGNATURE" ] || { echo "Hyprland is not running." >&2; exit 1; }
  hyprctl "$@"
}
# hyprctl exits 0 even when the Lua code fails.
lua() {
  local reply
  reply=$(hypr eval "$1")
  [ "$reply" = ok ] || { echo "$reply" >&2; exit 1; }
}
screen_workspace() {
  hypr -j monitors | bun -e '
    const monitor = (await Bun.stdin.json()).find(monitor => monitor.name === process.argv[1])
    if (monitor) console.log(monitor.activeWorkspace.id)' "$screen"
}
wayland() {
  if [ -z "${WAYLAND_DISPLAY:-}" ]; then
    local socket
    socket=$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -name 'wayland-*' ! -name '*.lock' -type s | sort | head -1)
    export WAYLAND_DISPLAY="${socket##*/}"
  fi
}

# Bash runs traps only between commands, so wait in the background: an interrupted run must not leave
# its compositor behind.
child=
run_child() {
  trap 'exit 143' TERM INT HUP
  "$@" &
  child=$!
  wait "$child"
}

command="${1:-}"
[ $# -eq 0 ] || shift
case "$command" in
  build)
    export CARGO_PROFILE_RELEASE_DEBUG=line-tables-only
    cd "$root"
    bun --filter @sunglint/native build:scene
    bun --filter @sunglint/native build:linux
    cargo build --locked -p sunglint-linux --examples --target-dir dist/.native-build/rust-target
    sh packages/native/scripts/build-hal.sh
    ;;
  check)
    log="$out/check.log"
    status=0
    SUNGLINT_GPU_DEBUG=1 "$@" 2>&1 | tee "$log" || status=$?
    if grep -q '^\[gpu ' "$log"; then
      echo "Vulkan validation reported problems; see $log" >&2
      exit 1
    fi
    exit "$status"
    ;;
  soft)
    VK_DRIVER_FILES=/usr/share/vulkan/icd.d/lvp_icd.json exec "$@"
    ;;
  profile)
    file="$out/profile-$(date +%H%M%S).data"
    # User-space samples only: this needs no change to kernel.perf_event_paranoid, unlike samply record.
    perf record -e cycles:u -F 999 --call-graph dwarf,8192 -o "$file" -- "$@"
    echo "$file"
    ;;
  screen)
    case "${1:-}" in
      on)
        [ -n "$(screen_workspace)" ] || hypr output create headless "$screen" >/dev/null
        lua "hl.monitor({ output = '$screen', mode = '${2:-1280x800}@60', position = 'auto', scale = ${3:-1} })"
        ;;
      off) hypr output remove "$screen" ;;
      *) usage; exit 1 ;;
    esac
    ;;
  run)
    workspace=$(screen_workspace)
    [ -n "$workspace" ] || { echo "Run 'linux-dev.sh screen on' first." >&2; exit 1; }
    # Hyprland starts the window, so carry over the directory and the variables that matter.
    launch="$out/run.sh" log="$out/run.log"
    {
      echo '#!/usr/bin/env bash'
      printf 'cd %q\n' "$PWD"
      while read -r name; do printf 'export %s=%q\n' "$name" "${!name}"; done \
        < <(compgen -e | grep -E '^(PATH|WAYLAND_DEBUG|(SUNGLINT|VK|MESA|RADV|RUST|BUN)_.*)$')
      printf 'exec'; printf ' %q' "$@"; printf ' > %q 2>&1\n' "$log"
    } > "$launch"
    chmod +x "$launch"
    lua "hl.exec_cmd([[$(printf %q "$launch")]], { workspace = '$workspace silent' })"
    echo "$log"
    ;;
  shot)
    wayland
    file="${1:-$out/shot.png}"
    grim -o "$screen" "$file"
    echo "$file"
    ;;
  weston)
    socket="sunglint-weston-$$"
    weston --backend=headless --renderer="${WESTON_RENDERER:-gl}" --socket="$socket" --width=1280 --height=800 > "$out/weston.log" 2>&1 &
    weston_pid=$!
    trap 'kill $child $weston_pid 2>/dev/null || true' EXIT
    for _ in $(seq 50); do [ -S "$XDG_RUNTIME_DIR/$socket" ] && break; sleep 0.1; done
    [ -S "$XDG_RUNTIME_DIR/$socket" ] || { cat "$out/weston.log" >&2; exit 1; }
    export WAYLAND_DISPLAY="$socket" DISPLAY=
    run_child "$@"
    ;;
  nested)
    wayland
    created=
    if [ -z "$(screen_workspace)" ]; then "$0" screen on >/dev/null; created=1; fi
    cat > "$out/nested.lua" <<'LUA'
hl.monitor({ output = '', mode = 'preferred', position = 'auto', scale = 1 })
hl.config({
  animations = { enabled = false },
  general = { gaps_in = 0, gaps_out = 0, border_size = 0 },
  input = { repeat_delay = 300, repeat_rate = 25 },
  misc = { disable_hyprland_logo = true },
})
LUA
    log="$out/nested.log" pid_file="$out/nested.pid"
    rm -f "$pid_file"
    cat > "$out/nested.sh" <<SH
#!/usr/bin/env bash
unset DISPLAY HYPRLAND_INSTANCE_SIGNATURE
export WAYLAND_DISPLAY=$WAYLAND_DISPLAY HYPRLAND_NO_SD_VARS=1 HYPRLAND_NO_SD_NOTIFY=1
echo \$\$ > $(printf %q "$pid_file")
exec Hyprland -c $(printf %q "$out/nested.lua") > $(printf %q "$log") 2>&1
SH
    chmod +x "$out/nested.sh"
    pid= instance= socket=
    stop() {
      kill $child $pid 2>/dev/null || true
      for _ in $(seq 30); do [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
      # A nested compositor leaves its socket directory behind.
      [ -z "$instance" ] || rm -rf "${XDG_RUNTIME_DIR:?}/hypr/$instance"
      [ -z "$created" ] || "$0" screen off >/dev/null
    }
    trap stop EXIT
    lua "hl.exec_cmd([[$(printf %q "$out/nested.sh")]], { workspace = '$(screen_workspace) silent' })"
    for _ in $(seq 60); do
      sleep 0.1
      [ -s "$pid_file" ] || continue
      pid=$(cat "$pid_file")
      read -r instance socket < <(hyprctl instances -j | bun -e '
        const found = (await Bun.stdin.json()).find(entry => entry.pid === Number(process.argv[1]))
        console.log(found?.instance ?? "", found?.wl_socket ?? "")' "$pid") || true
      [ -n "$socket" ] && [ -S "$XDG_RUNTIME_DIR/$socket" ] && break
    done
    [ -n "$socket" ] || { tail -20 "$log" >&2; exit 1; }
    run_child env HYPRLAND_INSTANCE_SIGNATURE="$instance" WAYLAND_DISPLAY="$socket" DISPLAY= "$@"
    ;;
  *) usage; [ "$command" = help ] || exit 1 ;;
esac
