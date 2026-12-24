import { Col, Row, Text, createSignal } from "@sunglint/ui"
import {
  Button, Drawer, DrawerBody, DrawerClose, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle,
  type DrawerSide,
} from "@sunglint/components"

const SIDES: readonly DrawerSide[] = ["left", "right", "top", "bottom"]

export default function DrawerEdgesDemo() {
  const [open, setOpen] = createSignal(false)
  const [side, setSide] = createSignal<DrawerSide>("right")

  const openEdge = (edge: DrawerSide) => {
    setSide(edge)
    setOpen(true)
  }

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text="Slide a drawer in from any viewport edge:" class="text-xs text-muted-text" />
      <Row class="items-center gap-2">
        {SIDES.map(edge => (
          <Button size="sm" variant="outline" onPress={() => openEdge(edge)}>{edge}</Button>
        ))}
      </Row>

      <Drawer
        open={open()}
        onOpenChange={setOpen}
        side={side()}
        size="sm"
      >
        <DrawerHeader>
          <DrawerTitle>{`Drawer (${side()})`}</DrawerTitle>
          <DrawerDescription>Docked flush to the viewport edge with full height or full width.</DrawerDescription>
        </DrawerHeader>
        <DrawerBody>
          <Col class="p-3 rounded-lg bg-panel border border-border">
            <Text text="Click the frosted backdrop or press Escape to dismiss." class="text-xs text-muted-text" />
          </Col>
        </DrawerBody>
        <DrawerFooter>
          <DrawerClose>
            <Button size="sm">Dismiss</Button>
          </DrawerClose>
        </DrawerFooter>
      </Drawer>
    </Col>
  )
}
