import { Col, Row, Text, createSignal } from "@sunglint/ui"
import {
  Button, Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@sunglint/components"

export default function DialogAlertDemo() {
  const [open, setOpen] = createSignal(false)
  const [status, setStatus] = createSignal("Active deployment: prod-us-east")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-4">
        <Text text={status()} class="text-sm text-text" />
        <Button size="sm" variant="destructive" onPress={() => setOpen(true)}>Delete Deployment</Button>
      </Row>

      <Dialog
        open={open()}
        onOpenChange={setOpen}
        alert
        size="sm"
      >
        <DialogHeader>
          <DialogTitle>Delete prod-us-east?</DialogTitle>
          <DialogDescription>
            This permanently removes the cluster configuration and cannot be undone. Backdrop clicks are disabled in alert mode.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button variant="destructive" onPress={() => {
              setStatus("Deployment deleted.")
              setOpen(false)
            }}>Delete Forever</Button>
        </DialogFooter>
      </Dialog>
    </Col>
  )
}
