#!/bin/sh
# Runs a command on a session bus of its own, on which a screen reader can be turned on unnoticed by the desktop.
# The accessibility bus keeps its socket in the runtime directory, and its switch in the user's settings. No other
# service can start here, because some would mount file systems or open windows.
set -e
case "$WAYLAND_DISPLAY" in
  /*) ;;
  *) export WAYLAND_DISPLAY="$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ;;
esac
directory=$(mktemp -d)
trap 'rm -rf --one-file-system "${directory:?}"' EXIT
mkdir "$directory/services"
cp /usr/share/dbus-1/services/org.a11y.Bus.service "$directory/services"
cat > "$directory/session.conf" <<XML
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:dir=$directory</listen>
  <servicedir>$directory/services</servicedir>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
XML
export XDG_RUNTIME_DIR="$directory" XDG_CONFIG_HOME="$directory/config" GSETTINGS_BACKEND=memory
unset AT_SPI_BUS_ADDRESS
dbus-run-session --config-file="$directory/session.conf" -- "$@"
