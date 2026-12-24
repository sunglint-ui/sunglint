import { cpSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { applicationIdentifier } from "./project.mjs"

const icon = "icon.png"

/** What the running application needs to know, so that the desktop connects its windows with its desktop entry. */
export function linuxAppInfo(project) {
  return { identifier: applicationIdentifier(project), ...(project.icon?.linux ? { icon } : {}) }
}

/** For a system package. `install.sh` writes one with absolute paths. */
function desktopEntry(project, id) {
  return ["[Desktop Entry]", "Type=Application", `Name=${project.executable}`, `Exec=${project.executable}`,
    ...(project.icon?.linux ? [`Icon=${id}`] : []), "Terminal=false", ""].join("\n")
}

// The id and the executable have only letters, digits, dots, dashes and underscores (see projectAt).
const installer = (id, executable) => `#!/bin/sh
# Install ${executable} for the current user, without root:
#   ./install.sh               copy it to ~/.local/opt and add it to the application menu
#   ./install.sh --uninstall   remove both, and keep the application's data
set -eu
id=${id}
executable=${executable}
here=$(dirname -- "$0")
target=$HOME/.local/opt/$id
entry=\${XDG_DATA_HOME:-$HOME/.local/share}/applications/$id.desktop
command=$HOME/.local/bin/$executable

linked() { [ "$(readlink -- "$command" 2>/dev/null)" = "$target/$executable" ]; }

case "\${1:-}" in
  '') ;;
  --uninstall)
    if linked; then rm -- "$command"; fi
    rm -f -- "$entry"
    rm -rf -- "$target"
    echo "Removed $executable."
    exit ;;
  *) echo "Usage: $0 [--uninstall]" >&2; exit 2 ;;
esac

# A desktop entry gives these characters a meaning.
case "$target" in
  *['"\`$\\%']*) echo "Cannot install below $HOME because of a special character in its name." >&2; exit 1 ;;
esac

# The installed copy can install itself again, so copy first.
mkdir -p -- "$HOME/.local/opt"
rm -rf -- "$target.new"
cp -R -- "$here" "$target.new"
rm -rf -- "$target"
mv -- "$target.new" "$target"

mkdir -p -- "$(dirname -- "$entry")"
while IFS= read -r line; do
  case "$line" in
    Exec=*) line="Exec=\\"$target/$executable\\"" ;;
    Icon=*) line="Icon=$target/${icon}" ;;
  esac
  printf '%s\\n' "$line"
done < "$target/$id.desktop" > "$entry"

mkdir -p -- "$HOME/.local/bin"
if [ -e "$command" ] || [ -L "$command" ]; then
  linked || echo "Left $command alone, which is not from this application." >&2
else
  ln -s -- "$target/$executable" "$command"
fi
echo "Installed $executable in $target."
`

/** Add what connects the application with the desktop. */
export function finishLinuxBundle(bundle, project) {
  const id = applicationIdentifier(project)
  if (project.icon?.linux) cpSync(project.icon.linux, join(bundle, icon))
  writeFileSync(join(bundle, `${id}.desktop`), desktopEntry(project, id))
  writeFileSync(join(bundle, "install.sh"), installer(id, project.executable), { mode: 0o755 })
}
