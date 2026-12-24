#!/bin/sh
# Runs a command with a PipeWire server of its own, which has one speaker and one microphone, both of them virtual. What
# plays on the speaker comes out of the microphone. The sound devices of the machine stay untouched.
set -e
case "$WAYLAND_DISPLAY" in
  ''|/*) ;;
  *) export WAYLAND_DISPLAY="$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ;;
esac
directory=$(mktemp -d)
servers=
finish() {
  for server in $servers; do kill "$server" 2>/dev/null || true; done
  wait
  rm -rf --one-file-system "${directory:?}"
}
trap finish EXIT
mkdir -p "$directory/config/pipewire/pipewire.conf.d" "$directory/config/wireplumber/wireplumber.conf.d"
cat > "$directory/config/pipewire/pipewire.conf.d/devices.conf" <<'CONF'
context.objects = [
  { factory = adapter args = {
      factory.name = support.null-audio-sink node.name = speaker media.class = Audio/Sink
      audio.position = [ FL FR ] monitor.channel-volumes = false object.linger = true
  } }
]
context.modules = [
  { name = libpipewire-module-loopback args = {
      audio.position = [ MONO ]
      capture.props = { node.name = cable stream.capture.sink = true target.object = speaker node.passive = true }
      playback.props = { node.name = microphone media.class = Audio/Source }
  } }
]
CONF
cat > "$directory/config/wireplumber/wireplumber.conf.d/devices.conf" <<'CONF'
wireplumber.profiles = { main = {
  hardware.audio = disabled hardware.bluetooth = disabled hardware.video-capture = disabled
} }
CONF
export XDG_RUNTIME_DIR="$directory" XDG_CONFIG_HOME="$directory/config" XDG_STATE_HOME="$directory/state"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$directory/none"
unset PULSE_SERVER PIPEWIRE_REMOTE PIPEWIRE_RUNTIME_DIR
for server in pipewire wireplumber pipewire-pulse; do
  "$server" > "$directory/$server.log" 2>&1 &
  servers="$! $servers"
  # The others give up if they cannot connect to the first at once.
  for _ in $(seq 100); do [ -S "$directory/pipewire-0" ] && break; sleep 0.05; done
done
for _ in $(seq 100); do
  if pw-metadata 2>/dev/null | grep -q 'default.audio.source.*microphone' && [ -S "$directory/pulse/native" ]; then ready=1; break; fi
  sleep 0.05
done
[ "$ready" ] || { cat "$directory"/*.log >&2; echo "The private sound server did not start." >&2; exit 1; }
# Programs would complain that they get no realtime priority.
PIPEWIRE_DEBUG=0 "$@"
