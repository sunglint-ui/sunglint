/** @jsxImportSource @sunglint/ui */
import { Window, type DesktopApplication } from "@sunglint/native/app"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { TimeSeriesChartApp } from "./app"

export default {
  name: "Sunglint Time Series",
  storageId: "sunglint-chart-example",
  mainWindow: "main",
  createView() {
    return (
      <Window
        id="main"
        title="Sunglint Time Series"
        size={{ width: 1080, height: 680 }}
        frameless
        titleBarHeight={44}
        themes={{ light: lightTheme, dark: darkTheme }}
      >
        <TimeSeriesChartApp />
      </Window>
    )
  },
} satisfies DesktopApplication
