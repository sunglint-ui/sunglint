import { Col, Text } from "@sunglint/ui"
import { Window, type DesktopApplication } from "@sunglint/native/app"

function Editor() {
  return (
    <Col width="100%" height="100%" class="p-6 bg-background">
      <Text text="Notes Editor" class="text-sm text-text" />
    </Col>
  )
}

export default {
  name: "Notes",
  mainWindow: "main",
  quitOnLastWindowClosed: "platform",
  singleInstance: true,
  onReady(app) {
    console.log("App active:", app.active.get())
  },
  onReopen({ app, hasVisibleWindows }) {
    if (!hasVisibleWindows) void app.openMainWindow()
  },
  async onBeforeQuit({ reason }) {
    return reason === "system" ? true : true
  },
  createView() {
    return (
      <Window
        id="main"
        title="Notes"
        closeBehavior="hide"
        onBeforeClose={() => true}
      >
        <Editor />
      </Window>
    )
  },
} satisfies DesktopApplication
