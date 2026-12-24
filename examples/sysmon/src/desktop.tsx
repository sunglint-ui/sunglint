/** @jsxImportSource @sunglint/ui */
import { TrayWindow, type DesktopApplication } from "@sunglint/native/app"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { SystemMonitorApp } from "./app"

export default {
  name: "Sunglint System Monitor",
  storageId: "sunglint-sysmon-example",
  mainWindow: "sysmon",
  createView() {
    return (
      <TrayWindow
        id="sysmon"
        title="System Monitor"
        tooltip="Sunglint System Monitor — CPU / GPU / Mem / Disk / Net"
        size={{ width: 344, height: 484 }}
        themes={{ light: lightTheme, dark: darkTheme }}
      >
        <SystemMonitorApp />
      </TrayWindow>
    )
  },
} satisfies DesktopApplication
