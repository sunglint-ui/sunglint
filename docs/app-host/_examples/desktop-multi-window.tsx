import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"
import {
  Application, TrayWindow, Window, runNativeApp, useApp, useCommand, useWindow,
} from "@sunglint/native/app"

function MainContent(props: { onOpenPrefs: () => void }) {
  const app = useApp()
  const win = useWindow()
  const [savedCount, setSavedCount] = createSignal(0)

  useCommand("file.save", () => {
    setSavedCount(c => c + 1)
  })

  return (
    <Col width="100%" height="100%" class="p-6 gap-4 bg-background">
      <Text text={`Saved ${savedCount()} time(s)`} class="text-base font-semibold text-text" />
      <Row class="gap-2">
        <Button onPress={props.onOpenPrefs}>Open Preferences</Button>
        <Button variant="outline" onPress={() => void app.showNotification({ title: "Sunglint", body: "Native notification sent." })}>Notify</Button>
        <Button variant="ghost" onPress={() => void win.saveFileDialog({ title: "Export Document", defaultName: "notes.md" })}>Save Dialog</Button>
      </Row>
    </Col>
  )
}

function DesktopRoot() {
  const [prefsOpen, setPrefsOpen] = createSignal(false)

  useApp({
    menu: [
      {
        label: "File",
        items: [
          { label: "Save", command: "file.save", shortcut: { key: "s" } },
          { type: "separator" },
          { label: "Preferences…", onSelect: () => { setPrefsOpen(true) }, shortcut: { key: "," } },
        ],
      },
    ],
  })

  return (
    <Application mainWindow="main">
      <Window
        id="main"
        title="Sunglint Notes"
        size={{ width: 960, height: 640 }}
        overlayOutpaint
      >
        <MainContent onOpenPrefs={() => setPrefsOpen(true)} />
      </Window>

      <Window
        id="prefs"
        title="Preferences"
        size={{ width: 480, height: 340 }}
        open={prefsOpen()}
        onOpenChange={setPrefsOpen}
      >
        <Col width="100%" height="100%" class="p-5 gap-2 bg-surface">
          <Text text="Application Preferences" class="text-sm font-semibold text-text" />
          <Text text="Secondary windows run in their own GPU scene while inheriting parent contexts." class="text-xs text-muted-text" />
        </Col>
      </Window>

      <TrayWindow id="tray" title="Quick Status" tooltip="Sunglint Notes" size={{ width: 300, height: 220 }}>
        <Col width="100%" height="100%" class="p-4 gap-2 bg-surface">
          <Text text="Menu Bar / System Tray" class="text-sm font-semibold text-text" />
          <Text text="Click the tray icon to toggle this popover window." class="text-xs text-muted-text" />
        </Col>
      </TrayWindow>
    </Application>
  )
}

export async function launchDesktopNotes() {
  await runNativeApp(import.meta.url, { name: "Sunglint Notes" }, () => () => <DesktopRoot />)
}
