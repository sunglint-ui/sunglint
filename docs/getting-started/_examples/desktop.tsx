import { Window, type DesktopApplication } from "@sunglint/native/app"
import { App } from "./App"

export default {
  name: "Hello Sunglint",
  mainWindow: "main",
  createView() {
    return <Window id="main" title="Hello Sunglint" size={{ width: 720, height: 520 }}><App /></Window>
  },
} satisfies DesktopApplication
