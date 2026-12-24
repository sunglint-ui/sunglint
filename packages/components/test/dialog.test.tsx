/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Text, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import {
  Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "../src"

describe("Dialog", () => {
  test("opens modal dialog, blocks background clicks, and closes via Close button, DialogClose, backdrop, and Escape", () => {
    const [open, setOpen] = createSignal(false)
    let bgClicks = 0

    const app = render(() => (
      <Col width={600} height={420} padding={20} gap={12}>
        <Button onPress={() => setOpen(true)}>Open Dialog</Button>
        <Button onPress={() => { bgClicks++ }}>Background Action</Button>

        <Dialog
          open={open()}
          onOpenChange={setOpen}
          size="sm"
        >
          <DialogHeader>
            <DialogTitle>Edit Profile</DialogTitle>
            <DialogDescription>Update your public display name.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Text text="Profile form fields" />
          </DialogBody>
          <DialogFooter>
            <DialogClose>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button onPress={() => setOpen(false)}>Save Changes</Button>
          </DialogFooter>
        </Dialog>
      </Col>
    ))
    try {
      expect(app.queryByRole("heading", { name: "Edit Profile" })).toBeNull()

      // Open dialog
      expect(app.click(app.getByRole("button", { name: "Open Dialog" }))).toBe(true)
      expect(open()).toBe(true)
      expect(app.getByRole("heading", { name: "Edit Profile" })).toBeDefined()
      expect(app.queryByLabel("Profile form fields")).not.toBeNull()

      // Close via top-right × button
      expect(app.click(app.getByRole("button", { name: "Close" }))).toBe(true)
      expect(open()).toBe(false)
      app.advanceTime(200)
      expect(app.queryByRole("heading", { name: "Edit Profile" })).toBeNull()

      // Re-open and close via DialogClose wrapper
      expect(app.click(app.getByRole("button", { name: "Open Dialog" }))).toBe(true)
      expect(open()).toBe(true)
      expect(app.click(app.getByRole("button", { name: "Cancel" }))).toBe(true)
      expect(open()).toBe(false)
      app.advanceTime(200)

      // Re-open and close via Escape
      expect(app.click(app.getByRole("button", { name: "Open Dialog" }))).toBe(true)
      expect(open()).toBe(true)
      expect(app.pressKey("Escape")).toBe(true)
      expect(open()).toBe(false)
      app.advanceTime(200)

      // Re-open and click outside on backdrop (dismisses dialog without triggering background button)
      expect(app.click(app.getByRole("button", { name: "Open Dialog" }))).toBe(true)
      expect(open()).toBe(true)
      app.click({ x: 8, y: 8 })
      expect(open()).toBe(false)
      expect(bgClicks).toBe(0)
    } finally {
      app.unmount()
    }
  })

  test("alert mode omits close button, blocks backdrop dismissal, and respects dismissOnEscape={false}", () => {
    const [open, setOpen] = createSignal(true)
    let confirmed = false

    const app = render(() => (
      <Col width={600} height={420} padding={20}>
        <Dialog
          open={open()}
          onOpenChange={setOpen}
          alert
          dismissOnEscape={false}
        >
          <DialogHeader>
            <DialogTitle>Delete Workspace?</DialogTitle>
            <DialogDescription>This action cannot be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose>
              <Button variant="outline">Keep</Button>
            </DialogClose>
            <Button variant="destructive" onPress={() => {
                confirmed = true
                setOpen(false)
              }}>Delete</Button>
          </DialogFooter>
        </Dialog>
      </Col>
    ))
    try {
      expect(app.getByRole("heading", { name: "Delete Workspace?" })).toBeDefined()
      expect(app.queryByRole("button", { name: "Close" })).toBeNull()

      // Backdrop click does NOT close alert dialog
      app.click({ x: 6, y: 6 })
      expect(open()).toBe(true)

      // Escape does NOT close when dismissOnEscape={false}
      app.pressKey("Escape")
      expect(open()).toBe(true)

      // Explicit confirm button closes
      expect(app.click(app.getByRole("button", { name: "Delete" }))).toBe(true)
      expect(confirmed).toBe(true)
      expect(open()).toBe(false)
    } finally {
      app.unmount()
    }
  })
})
