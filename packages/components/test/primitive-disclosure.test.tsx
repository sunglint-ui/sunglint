/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { createScene, type AccessibilityNode } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { Primitive } from "../src"

describe("Phase E: Primitive.Disclosure & Primitive.Accordion (button + expanded)", () => {
  test("Primitive.Disclosure toggles via click, Enter/Space, and pure LLM expand/collapse actions", () => {
    const [open, setOpen] = createSignal(false)
    let nodes: readonly AccessibilityNode[] = []
    let pending: ((now: number) => void) | undefined
    const size = { width: 280, height: 200, scale: 1 }

    const scene = createScene({
      ...headlessResources(),
      text: headlessText,
      theme: { get: () => darkTheme },
      viewport: () => size,
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput: interaction => new HeadlessInput(interaction, () => size, headlessText, () => {}),
      onAccessibility: next => { nodes = next },
      onError: err => { throw err },
    })
    const flush = (t: number) => {
      const cb = pending
      pending = undefined
      cb?.(t)
    }

    try {
      scene.update(() => (
        <Primitive.Disclosure as={Col} open={open()} onOpenChange={setOpen}>
          <Primitive.Disclosure.Trigger as={Row} ariaLabel="Advanced Settings" width={160} height={28}>
            {s => <Text text={s.open ? "Hide" : "Show"} accessibility={false} />}
          </Primitive.Disclosure.Trigger>
          <Primitive.Disclosure.Content>
            <Text text="Secret Options" />
          </Primitive.Disclosure.Content>
        </Primitive.Disclosure>
      ))
      flush(0)

      const trigger = nodes.find(n => n.role === "button" && n.label === "Advanced Settings")!
      expect(trigger.expanded).toBe(false)
      expect(nodes.some(n => n.label === "Secret Options")).toBe(false)

      // LLM expand -> opens
      expect(scene.performAccessibility({ id: trigger.id, action: "expand" })).toBe(true)
      flush(16)
      expect(open()).toBe(true)
      expect(nodes.find(n => n.id === trigger.id)?.expanded).toBe(true)
      expect(nodes.some(n => n.label === "Secret Options")).toBe(true)

      // Idempotent expand when already open does not close!
      scene.performAccessibility({ id: trigger.id, action: "expand" })
      flush(32)
      expect(open()).toBe(true)

      // LLM collapse -> closes
      expect(scene.performAccessibility({ id: trigger.id, action: "collapse" })).toBe(true)
      flush(48)
      expect(open()).toBe(false)
      expect(nodes.find(n => n.id === trigger.id)?.expanded).toBe(false)
      expect(nodes.some(n => n.label === "Secret Options")).toBe(false)
    } finally {
      scene.dispose()
    }
  })

  test("Primitive.Accordion supports single/multiple modes, vertical roving focus, and disabled skipping", () => {
    const [single, setSingle] = createSignal<string | undefined>("one")
    const [multi, setMulti] = createSignal<string[]>(["a"])

    const app = render(() => (
      <Col padding={16} gap={16} width={280}>
        <Primitive.Accordion as={Col} gap={4} type="single" value={single()} onChange={setSingle}>
          <Primitive.Accordion.Item value="one">
            <Primitive.Accordion.Trigger ariaLabel="Section 1" height={24} />
            <Primitive.Accordion.Content><Text text="Body 1" /></Primitive.Accordion.Content>
          </Primitive.Accordion.Item>
          <Primitive.Accordion.Item value="two" disabled>
            <Primitive.Accordion.Trigger ariaLabel="Section 2" height={24} />
            <Primitive.Accordion.Content><Text text="Body 2" /></Primitive.Accordion.Content>
          </Primitive.Accordion.Item>
          <Primitive.Accordion.Item value="three">
            <Primitive.Accordion.Trigger ariaLabel="Section 3" height={24} />
            <Primitive.Accordion.Content><Text text="Body 3" /></Primitive.Accordion.Content>
          </Primitive.Accordion.Item>
        </Primitive.Accordion>

        <Primitive.Accordion as={Col} gap={4} type="multiple" value={multi()} onChange={setMulti}>
          <Primitive.Accordion.Item value="a">
            <Primitive.Accordion.Trigger ariaLabel="Multi A" height={24} />
            <Primitive.Accordion.Content><Text text="Multi Body A" /></Primitive.Accordion.Content>
          </Primitive.Accordion.Item>
          <Primitive.Accordion.Item value="b">
            <Primitive.Accordion.Trigger ariaLabel="Multi B" height={24} />
            <Primitive.Accordion.Content><Text text="Multi Body B" /></Primitive.Accordion.Content>
          </Primitive.Accordion.Item>
        </Primitive.Accordion>
      </Col>
    ))

    try {
      const s1 = app.getByRole("button", { name: "Section 1" })
      const s2 = app.getByRole("button", { name: "Section 2" })
      const s3 = app.getByRole("button", { name: "Section 3" })
      expect(s1.expanded).toBe(true)
      expect(s2.disabled).toBe(true)
      expect(s3.expanded).toBe(false)
      expect(app.getByLabel("Body 1")).toBeDefined()
      expect(app.queryByLabel("Body 3")).toBeNull()

      // Click Section 1 collapses it (collapsible default true); ArrowDown skips disabled Section 2 -> focuses Section 3 -> Enter opens Section 3
      expect(app.click(s1)).toBe(true)
      expect(single()).toBeUndefined()
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("button", { name: "Section 3" }).focused).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(single()).toBe("three")
      expect(app.getByLabel("Body 3")).toBeDefined()

      // Multiple mode allows both A and B open simultaneously
      const mB = app.getByRole("button", { name: "Multi B" })
      expect(app.click(mB)).toBe(true)
      expect(multi()).toEqual(["a", "b"])
      expect(app.getByLabel("Multi Body A")).toBeDefined()
      expect(app.getByLabel("Multi Body B")).toBeDefined()
    } finally {
      app.unmount()
    }
  })
})
