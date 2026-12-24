import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Toaster, createToaster } from "@sunglint/components"

export default function ToastActionDemo() {
  const toaster = createToaster()
  const [status, setStatus] = createSignal("Ready")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-2">
        <Button size="sm" variant="outline" onPress={() => {
            setStatus("Archived item")
            toaster.show({
              title: "Item archived",
              description: "Moved to Archived Projects.",
              durationMs: 6000,
              action: {
                label: "Undo",
                onPress: () => setStatus("Restored item via Undo"),
              },
            })
          }}>Archive Item (with Undo)</Button>
        <Button size="sm" variant="outline" onPress={() => toaster.warning("Offline mode", {
            description: "Changes will sync once connectivity returns.",
            durationMs: 0,
          })}>Persistent Toast</Button>
        <Button size="sm" variant="ghost" onPress={() => toaster.dismissAll()}>Dismiss All</Button>
      </Row>
      <Text text={`Status: ${status()}`} class="text-xs text-muted-text" />
      <Toaster toaster={toaster} />
    </Col>
  )
}
