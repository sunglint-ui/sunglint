/** @jsxImportSource @sunglint/ui */
import { basename } from "node:path"
import { Window, useWindow, type DesktopApplication } from "@sunglint/native/app"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { PlayerApp, type PlayerMediaSelection } from "./app"

function DesktopPlayerContent() {
  const window = useWindow()

  async function pickNativeVideo(): Promise<PlayerMediaSelection | null> {
    const selected = await window.openFileDialog({
      title: "Open Video File",
      extensions: ["mp4", "mov", "m4v", "webm", "mkv", "avi", "ogv"],
    })
    const path = selected?.[0]
    if (!path) return null
    return {
      source: path,
      title: basename(path),
      origin: "local",
    }
  }

  return (
    <PlayerApp
      translucent
      onPickFile={pickNativeVideo}
      onChromeVisibilityChange={visible => window.setWindowControlsVisible(visible)}
    />
  )
}

export default {
  name: "Sunglint Player",
  storageId: "sunglint-player-example",
  mainWindow: "main",
  createView() {
    return (
      <Window
        id="main"
        title="Sunglint Player"
        size={{ width: 960, height: 620 }}
        frameless
        backgroundMaterial="sidebar"
        titleBarHeight={44}
        themes={{ light: lightTheme, dark: darkTheme }}
      >
        <DesktopPlayerContent />
      </Window>
    )
  },
} satisfies DesktopApplication
