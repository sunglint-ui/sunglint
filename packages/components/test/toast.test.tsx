/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col } from "@sunglint/ui"
import { FineTree, createLayout } from "@sunglint/ui/host"
import { headlessText } from "../../testing/src/text"
import { render } from "../../testing/src"
import { Button, Toaster, createToaster } from "../src"

describe("Toast & Toaster", () => {
  test("displays stacked toasts, enforces maxVisible, executes action, and dismisses via close button", () => {
    const toaster = createToaster({ maxVisible: 2, defaultDurationMs: 0 })
    let undone = false

    const app = render(() => (
      <Col width={640} height={420} padding={20}>
        <Button onPress={() => toaster.success("Project deployed", {
            description: "Version 2.4.1 is live.",
            action: { label: "Undo", onPress: () => { undone = true } },
          })}>Notify</Button>
        <Toaster toaster={toaster} position="bottom-right" />
      </Col>
    ), { size: { width: 640, height: 420 } })
    try {
      expect(toaster.toasts()).toHaveLength(0)

      // Trigger first toast via button click
      expect(app.click(app.getByRole("button", { name: "Notify" }))).toBe(true)
      expect(toaster.toasts()).toHaveLength(1)
      expect(app.queryByLabel("Project deployed")).not.toBeNull()

      // Clicking action invokes handler and dismisses toast
      expect(app.click(app.getByRole("button", { name: "Undo" }))).toBe(true)
      expect(undone).toBe(true)
      expect(toaster.toasts()).toHaveLength(0)

      // Enforces maxVisible (2)
      toaster.show({ title: "First" })
      toaster.warning("Second")
      toaster.error("Third")
      app.flush()
      expect(toaster.toasts().map(t => t.title)).toEqual(["Second", "Third"])

      // Dismiss via per-toast close button
      expect(app.click(app.getByRole("button", { name: "Dismiss Third" }))).toBe(true)
      expect(toaster.toasts().map(t => t.title)).toEqual(["Second"])

      toaster.dismissAll()
      expect(toaster.toasts()).toHaveLength(0)
    } finally {
      app.unmount()
    }
  })

  test("auto-dismisses after durationMs and pauses while hovered", async () => {
    const toaster = createToaster()

    const app = render(() => (
      <Col width={640} height={420} padding={20}>
        <Toaster toaster={toaster} />
      </Col>
    ), { size: { width: 640, height: 420 } })
    try {
      toaster.show({ title: "Auto closing", durationMs: 35 })
      app.flush()
      expect(toaster.toasts()).toHaveLength(1)

      // Hover over toast -> pauses timer
      const toastLabel = app.getByLabel("Auto closing")
      app.hover(toastLabel)
      await Bun.sleep(55)
      app.flush()
      expect(toaster.toasts()).toHaveLength(1)

      // Move pointer away -> resumes timer and auto-dismisses
      app.hover({ x: 4, y: 4 })
      await Bun.sleep(55)
      app.flush()
      expect(toaster.toasts()).toHaveLength(0)
    } finally {
      app.unmount()
    }
  })

  test("reserves shadow bleed padding inside the overlay container without shrinking toast width", () => {
    const toaster = createToaster({ defaultDurationMs: 0 })
    const tree = new FineTree(() => {}, () => {})
    const layout = createLayout(0, tree.dirtyPaint, headlessText)

    try {
      tree.mount(() => (
        <Col width={640} height={420} padding={20}>
          <Toaster id="toast-stack" toaster={toaster} position="bottom-right" width={340} />
        </Col>
      ))
      toaster.show({ title: "Shadow check", description: "Outer drop shadow must not be clipped." })

      const overlay = [...tree.overlays][0]
      expect(overlay).toBeDefined()
      const desired = layout.measureRoot(overlay!.root, 640, true)
      layout.placeRoot(overlay!.root, desired.height)

      const stack = overlay!.root.layoutChildren[0]!
      const card = stack.layoutChildren[0]!

      // Toast card keeps the exact requested width (340) while overlay bounds include shadow bleed on all 4 sides
      expect(card.bounds.width).toBe(340)
      expect(overlay!.root.bounds.width).toBe(388)
      expect(card.bounds.x - overlay!.root.bounds.x).toBeGreaterThanOrEqual(24)
      expect(overlay!.root.bounds.width - (card.bounds.x + card.bounds.width)).toBeGreaterThanOrEqual(24)
      expect(card.bounds.y - overlay!.root.bounds.y).toBeGreaterThanOrEqual(20)
      expect(overlay!.root.bounds.height - (card.bounds.y + card.bounds.height)).toBeGreaterThanOrEqual(32)
    } finally {
      tree.dispose()
    }
  })
})
