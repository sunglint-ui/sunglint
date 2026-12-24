import { Col, Row, Text, createSignal } from "@sunglint/ui"
import {
  Button, Drawer, DrawerBody, DrawerClose, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle,
  Field, Input, Label, Switch,
} from "@sunglint/components"

export default function DrawerBasicDemo() {
  const [open, setOpen] = createSignal(false)
  const [layerName, setLayerName] = createSignal("Hero Card")
  const [clipContent, setClipContent] = createSignal(true)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-4">
        <Col class="gap-0.5">
          <Text text={`Layer: ${layerName()}`} class="text-sm font-medium text-text" />
          <Text text={`Clip children: ${clipContent() ? "enabled" : "disabled"}`} class="text-xs text-muted-text" />
        </Col>
        <Button size="sm" variant="outline" onPress={() => setOpen(true)}>Open Inspector</Button>
      </Row>

      <Drawer
        open={open()}
        onOpenChange={setOpen}
        side="right"
      >
        <DrawerHeader>
          <DrawerTitle>Layer Inspector</DrawerTitle>
          <DrawerDescription>Edit layout and clipping settings for the selected node.</DrawerDescription>
        </DrawerHeader>
        <DrawerBody>
          <Field label="Layer Name">
            <Input value={layerName()} onChange={setLayerName} />
          </Field>
          <Label text="Clip Children" class="items-start gap-2.5">
            <Col class="pt-0.5">
              <Switch checked={clipContent()} onChange={setClipContent} />
            </Col>
            <Col class="gap-0.5">
              <Text text="Clip Children" accessibility={false} class="text-sm font-medium text-text" />
              <Text text="Mask child paint records to this layer's rounded bounds." accessibility={false} class="text-xs text-muted-text" />
            </Col>
          </Label>
        </DrawerBody>
        <DrawerFooter>
          <DrawerClose>
            <Button variant="outline">Close</Button>
          </DrawerClose>
          <Button onPress={() => setOpen(false)}>Done</Button>
        </DrawerFooter>
      </Drawer>
    </Col>
  )
}
