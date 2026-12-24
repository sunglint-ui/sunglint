import { Col, Row, Text, createSignal } from "@sunglint/ui"
import {
  Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  type DialogSize,
} from "@sunglint/components"

export default function DialogSizesDemo() {
  const [open, setOpen] = createSignal(false)
  const [activeSize, setActiveSize] = createSignal<DialogSize>("md")

  const openSized = (size: DialogSize) => {
    setActiveSize(size)
    setOpen(true)
  }

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text="Select a dialog width preset:" class="text-xs text-muted-text" />
      <Row class="items-center gap-2">
        <Button size="sm" variant="outline" onPress={() => openSized("sm")}>Small (360px)</Button>
        <Button size="sm" variant="outline" onPress={() => openSized("md")}>Medium (440px)</Button>
        <Button size="sm" variant="outline" onPress={() => openSized("lg")}>Large (560px)</Button>
      </Row>

      <Dialog
        open={open()}
        onOpenChange={setOpen}
        size={activeSize()}
      >
        <DialogHeader>
          <DialogTitle>{`Dialog size="${activeSize()}"`}</DialogTitle>
          <DialogDescription>
            Modals render in a top-level GPU overlay with frosted backdrop blur and automatic viewport margins.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Col class="p-3 rounded-lg bg-panel border border-border">
            <Text
              text="Background interactions are automatically blocked while the modal is open."
              class="text-xs text-muted-text"
            />
          </Col>
        </DialogBody>
        <DialogFooter>
          <DialogClose>
            <Button size="sm">Got it</Button>
          </DialogClose>
        </DialogFooter>
      </Dialog>
    </Col>
  )
}
