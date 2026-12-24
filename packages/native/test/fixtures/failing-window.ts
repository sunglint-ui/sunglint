// An app whose window opens and then fails. With "handled" as an argument, the window's content waits for the error.
import { Rect, type ViewHost } from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/host"
import { Window, useApp, useWindow, type DesktopApplication } from "../../src/app"

function Content() {
  const app = useApp()
  const window = useWindow()
  if (process.argv.includes("handled")) void window.closed.catch(() => app.quit())
  return createComponent(Rect, { width: 50, height: 50, connect(_host: ViewHost) { throw new TypeError("boom") } })
}

export const definition: DesktopApplication = {
  name: "sunglint window test",
  storageId: process.env.SUNGLINT_QUIT_DIRECTORY,
  mainWindow: "main",
  createView: () => createComponent(Window, {
    id: "main", size: { width: 200, height: 120 },
    get children() { return createComponent(Content, {}) },
  }),
}

export default { desktop: async () => ({ default: definition }) }
