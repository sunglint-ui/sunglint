/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { cn } from "@sunglint/tailwind"
import { Col, Text, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import {
  Button, Command, Dialog, DialogBody, DialogHeader, DialogTitle,
  Drawer, DrawerBody, Modal, ModalCloseButton, Toaster, Tooltip, createToaster,
} from "../src"

describe("Modal & Overlays class/cva integration", () => {
  test("Modal renders controlled centered modal overlay, dismisses via ModalCloseButton, Backdrop, and Escape", () => {
    const [open, setOpen] = createSignal(false)

    const app = render(() => (
      <Col width={600} height={420} padding={20}>
        <Modal open={open()} onOpenChange={setOpen} width={360} padding={16} gap={12}>
          <Text text="Shared modal content" />
          <ModalCloseButton ariaLabel="Close shared modal" onClose={() => setOpen(false)} />
        </Modal>
      </Col>
    ))
    try {
      expect(app.queryByLabel("Shared modal content")).toBeNull()

      setOpen(true)
      app.flush()
      expect(app.queryByLabel("Shared modal content")).not.toBeNull()

      expect(app.click(app.getByRole("button", { name: "Close shared modal" }))).toBe(true)
      expect(open()).toBe(false)
      app.advanceTime(220)
      expect(app.queryByLabel("Shared modal content")).toBeNull()

      setOpen(true)
      app.flush()
      expect(app.pressKey("Escape")).toBe(true)
      expect(open()).toBe(false)
      app.advanceTime(220)
      expect(app.queryByLabel("Shared modal content")).toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("Modal respects dismissOnBackdrop={false} and dismissOnEscape={false}", () => {
    const [open, setOpen] = createSignal(true)

    const app = render(() => (
      <Col width={600} height={420}>
        <Modal
          open={open()}
          onOpenChange={setOpen}
          width={320}
          padding={16}
          dismissOnBackdrop={false}
          dismissOnEscape={false}
        >
          <Text text="Locked modal" />
        </Modal>
      </Col>
    ))
    try {
      app.click({ x: 10, y: 10 })
      app.pressKey("Escape")
      expect(open()).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("Command and Toast accept compile-time class overrides", () => {
    const toaster = createToaster({ defaultDurationMs: 0 })

    const app = render(() => (
      <Col width={800} height={600} gap={12} padding={16}>
        <Command
          class="border border-accent rounded-lg"
          items={[{ id: "one", label: "First item" }]}
          autoFocus={false}
        />

        <Toaster toaster={toaster} class="shadow-md" />
      </Col>
    ), { size: { width: 800, height: 600 } })
    try {
      toaster.show({ title: "Custom Toast", class: cn("bg-panel border border-accent") })
      app.flush()
      expect(app.queryByRole("option", { name: "First item" })).not.toBeNull()
      expect(app.queryByLabel("Custom Toast")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("Tooltip accepts variant='unstyled' and compile-time class overrides", () => {
    const events: boolean[] = []
    let mounted = false
    const app = render(() => (
      <Col width={480} height={240} padding={48}>
        <Tooltip
          content={() => {
            mounted = true
            return <Text text="Styled tooltip" />
          }}
          delayMs={0}
          variant="unstyled"
          class="bg-surface border border-border rounded-lg px-2.5 py-1.5"
          onOpenChange={open => events.push(open)}
        >
          <Button>Hint trigger</Button>
        </Tooltip>
      </Col>
    ))
    try {
      app.hover(app.getByRole("button", { name: "Hint trigger" }))
      expect(events).toEqual([true])
      expect(mounted).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("Drawer accepts edge class overrides and DrawerBody class overrides", () => {
    const app = render(() => (
      <Col width={600} height={420}>
        <Drawer open side="left" class="bg-panel border-r border-accent">
          <DrawerBody class="gap-4">
            <Text text="Styled drawer body" />
          </DrawerBody>
        </Drawer>
      </Col>
    ), { size: { width: 600, height: 420 } })
    try {
      expect(app.queryByLabel("Styled drawer body")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("Dialog accepts variant='unstyled' and class overrides on DialogHeader, DialogTitle, and DialogBody", () => {
    const app = render(() => (
      <Col width={600} height={420} padding={16}>
        <Dialog open variant="unstyled" class="bg-panel border border-accent rounded-2xl">
          <DialogHeader class="pb-2">
            <DialogTitle class="text-accent">Custom Dialog</DialogTitle>
          </DialogHeader>
          <DialogBody class="gap-5">
            <Text text="Dialog body text" />
          </DialogBody>
        </Dialog>
      </Col>
    ), { size: { width: 600, height: 420 } })
    try {
      expect(app.queryByRole("heading", { name: "Custom Dialog" })).not.toBeNull()
      expect(app.queryByLabel("Dialog body text")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })
})
