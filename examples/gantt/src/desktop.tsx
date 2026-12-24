/** @jsxImportSource @sunglint/ui */
import { Window, type DesktopApplication } from "@sunglint/native/app"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { GanttApp } from "./app"

export default {
  name: "Sunglint Project Gantt",
  storageId: "sunglint-gantt-example",
  mainWindow: "main",
  createView() {
    return (
      <Window
        id="main"
        title="Sunglint Project Gantt"
        size={{ width: 1120, height: 680 }}
        frameless
        titleBarHeight={44}
        themes={{ light: lightTheme, dark: darkTheme }}
      >
        <GanttApp />
      </Window>
    )
  },
} satisfies DesktopApplication
