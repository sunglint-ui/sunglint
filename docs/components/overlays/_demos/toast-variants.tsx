import { Col, Row, Text } from "@sunglint/ui"
import { Button, Toaster, createToaster } from "@sunglint/components"

export default function ToastVariantsDemo() {
  const toaster = createToaster({ maxVisible: 4 })

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text="Trigger non-blocking GPU notifications (hover any toast to pause auto-dismiss):" class="text-xs text-muted-text" />
      <Row class="items-center gap-2">
        <Button size="sm" variant="outline" onPress={() => toaster.show({
            title: "Build queued",
            description: "Incremental shader compilation started.",
          })}>Default</Button>
        <Button size="sm" variant="outline" onPress={() => toaster.success("Deployment complete", {
            description: "Release v2.4.1 promoted to 6 edge regions.",
          })}>Success</Button>
        <Button size="sm" variant="outline" onPress={() => toaster.warning("High atlas usage", {
            description: "Glyph cache reached 85% capacity.",
          })}>Warning</Button>
        <Button size="sm" variant="destructive" onPress={() => toaster.error("Upload failed", {
            description: "The remote registry returned HTTP 503.",
          })}>Error</Button>
      </Row>
      <Toaster toaster={toaster} />
    </Col>
  )
}
