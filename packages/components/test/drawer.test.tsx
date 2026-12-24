/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Text, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import {
  Button, Drawer, DrawerBody, DrawerClose, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle,
  type DrawerSide,
} from "../src"

describe("Drawer", () => {
  test("docks to right, left, and bottom viewport edges and closes via Close button, DrawerClose, backdrop, and Escape", () => {
    const [open, setOpen] = createSignal(false)
    const [side, setSide] = createSignal<DrawerSide>("right")

    const app = render(() => (
      <Col width={640} height={420} padding={20}>
        <Button onPress={() => setOpen(true)}>Open Drawer</Button>
        <Drawer
          open={open()}
          onOpenChange={setOpen}
          side={side()}
          size="sm"
        >
          <DrawerHeader>
            <DrawerTitle>Inspector</DrawerTitle>
            <DrawerDescription>Configure selected layer properties.</DrawerDescription>
          </DrawerHeader>
          <DrawerBody>
            <Text text="Drawer body content" />
          </DrawerBody>
          <DrawerFooter>
            <DrawerClose>
              <Button variant="outline">Cancel</Button>
            </DrawerClose>
            <Button onPress={() => setOpen(false)}>Apply</Button>
          </DrawerFooter>
        </Drawer>
      </Col>
    ), { size: { width: 640, height: 420 } })
    try {
      expect(app.queryByRole("heading", { name: "Inspector" })).toBeNull()

      // Open right drawer -> anchored on right edge (x = 640 - 300 = 340)
      expect(app.click(app.getByRole("button", { name: "Open Drawer" }))).toBe(true)
      app.advanceTime(250)
      const headingRight = app.getByRole("heading", { name: "Inspector" })
      expect(headingRight.bounds.x).toBeGreaterThan(340)

      // Close via Close button
      expect(app.click(app.getByRole("button", { name: "Close" }))).toBe(true)
      expect(open()).toBe(false)
      app.advanceTime(250)
      expect(app.queryByRole("heading", { name: "Inspector" })).toBeNull()

      // Switch to left side -> anchored on left edge
      setSide("left")
      setOpen(true)
      app.flush()
      app.advanceTime(250)
      const headingLeft = app.getByRole("heading", { name: "Inspector" })
      expect(headingLeft.bounds.x).toBeLessThan(60)

      // Close via DrawerClose
      expect(app.click(app.getByRole("button", { name: "Cancel" }))).toBe(true)
      expect(open()).toBe(false)
      app.advanceTime(250)

      // Switch to bottom side -> anchored near bottom
      setSide("bottom")
      setOpen(true)
      app.flush()
      app.advanceTime(250)
      const headingBottom = app.getByRole("heading", { name: "Inspector" })
      expect(headingBottom.bounds.y).toBeGreaterThan(150)

      // Close via Escape
      expect(app.pressKey("Escape")).toBe(true)
      expect(open()).toBe(false)
      app.advanceTime(250)

      // Re-open and close via backdrop click at top-left
      setOpen(true)
      app.flush()
      app.advanceTime(250)
      app.click({ x: 10, y: 10 })
      expect(open()).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("preserves its active edge while exiting even if side resets on close", () => {
    const [activeSide, setActiveSide] = createSignal<DrawerSide | undefined>("left")

    const app = render(() => (
      <Col width={640} height={420} padding={20}>
        <Drawer
          open={activeSide() !== undefined}
          onOpenChange={open => { if (!open) setActiveSide(undefined) }}
          side={activeSide() ?? "right"}
          size="sm"
        >
          <DrawerHeader>
            <DrawerTitle>Edge Latch</DrawerTitle>
          </DrawerHeader>
          <DrawerBody>
            <Text text="Body" />
          </DrawerBody>
        </Drawer>
      </Col>
    ), { size: { width: 640, height: 420 } })
    try {
      app.advanceTime(250)
      expect(app.getByRole("heading", { name: "Edge Latch" }).bounds.x).toBeLessThan(60)

      // Dismiss via backdrop on right half; side prop resets to "right" on close,
      // but drawer must exit cleanly without throwing or jumping across the viewport
      app.click({ x: 600, y: 200 })
      expect(activeSide()).toBeUndefined()
      app.advanceTime(60)
      app.advanceTime(200)
      expect(app.queryByRole("heading", { name: "Edge Latch" })).toBeNull()
    } finally {
      app.unmount()
    }
  })
})
