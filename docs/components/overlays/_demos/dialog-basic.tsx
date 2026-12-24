import { Col, Row, Text, createSignal } from "@sunglint/ui"
import {
  Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Field, Input,
} from "@sunglint/components"

export default function DialogBasicDemo() {
  const [open, setOpen] = createSignal(false)
  const [savedName, setSavedName] = createSignal("Ada Lovelace")
  const [savedRole, setSavedRole] = createSignal("Principal Engineer")
  const [draftName, setDraftName] = createSignal(savedName())
  const [draftRole, setDraftRole] = createSignal(savedRole())

  const openEditor = () => {
    setDraftName(savedName())
    setDraftRole(savedRole())
    setOpen(true)
  }

  const save = () => {
    setSavedName(draftName())
    setSavedRole(draftRole())
    setOpen(false)
  }

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-4">
        <Col class="gap-0.5">
          <Text text={savedName()} class="text-sm font-medium text-text" />
          <Text text={savedRole()} class="text-xs text-muted-text" />
        </Col>
        <Button size="sm" variant="outline" onPress={openEditor}>Edit Profile</Button>
      </Row>

      <Dialog
        open={open()}
        onOpenChange={setOpen}
      >
        <DialogHeader>
          <DialogTitle>Edit Profile</DialogTitle>
          <DialogDescription>Update your public display details. Press Escape or click outside to cancel.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field label="Display Name">
            <Input value={draftName()} onChange={setDraftName} />
          </Field>
          <Field label="Role">
            <Input value={draftRole()} onChange={setDraftRole} />
          </Field>
        </DialogBody>
        <DialogFooter>
          <DialogClose>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button onPress={save}>Save Changes</Button>
        </DialogFooter>
      </Dialog>
    </Col>
  )
}
