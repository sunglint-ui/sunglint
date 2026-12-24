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

describe("Phase D: Primitive.Menu compound primitives (menuitem)", () => {
  test("supports dropdown trigger, keyboard navigation, CheckboxItem, disabled skipping, and Escape focus restore", () => {
    const actions: string[] = []
    const [wrap, setWrap] = createSignal(false)

    const app = render(() => (
      <Col padding={16} width={280}>
        <Primitive.Menu>
          <Primitive.Menu.Trigger as={Row} ariaLabel="File Actions" width={120} height={28}>
            <Text text="Actions" accessibility={false} />
          </Primitive.Menu.Trigger>
          <Primitive.Menu.Content as={Col} width={180}>
            <Primitive.Menu.Item as={Row} label="Rename" onSelect={() => actions.push("rename")} height={28}>
              <Text text="Rename" accessibility={false} />
            </Primitive.Menu.Item>
            <Primitive.Menu.Item as={Row} label="Archive" disabled onSelect={() => actions.push("archive")} height={28}>
              <Text text="Archive" accessibility={false} />
            </Primitive.Menu.Item>
            <Primitive.Menu.CheckboxItem
              as={Row}
              label="Word Wrap"
              checked={wrap()}
              onChange={setWrap}
              height={28}
            >
              {s => <Text text={s.checked ? "[x] Wrap" : "[ ] Wrap"} accessibility={false} />}
            </Primitive.Menu.CheckboxItem>
          </Primitive.Menu.Content>
        </Primitive.Menu>
      </Col>
    ))

    try {
      const trigger = app.getByRole("button", { name: "File Actions" })
      expect(trigger.expanded).toBe(false)

      // Open via click
      expect(app.click(trigger)).toBe(true)
      expect(app.getByRole("button", { name: "File Actions" }).expanded).toBe(true)

      const rename = app.getByRole("menuitem", { name: "Rename" })
      const archive = app.getByRole("menuitem", { name: "Archive" })
      const wrapItem = app.getByRole("menuitem", { name: "Word Wrap" })
      expect(archive.disabled).toBe(true)
      expect(wrapItem.checked).toBe(false)

      // Clicking CheckboxItem toggles without closing menu
      expect(app.click(wrapItem)).toBe(true)
      expect(wrap()).toBe(true)
      expect(app.getByRole("button", { name: "File Actions" }).expanded).toBe(true)
      expect(app.getByRole("menuitem", { name: "Word Wrap" }).checked).toBe(true)

      // Clicking disabled item does nothing
      app.click(archive)
      expect(actions).toEqual([])

      // Clicking action item invokes onSelect and closes menu
      expect(app.click(rename)).toBe(true)
      expect(actions).toEqual(["rename"])
      expect(app.getByRole("button", { name: "File Actions" }).expanded).toBe(false)

      // Keyboard ArrowDown opens with first item highlighted, ArrowDown skips Archive -> Word Wrap, Enter toggles
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("button", { name: "File Actions" }).expanded).toBe(true)
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(wrap()).toBe(false)

      // Escape closes and keeps focus on trigger
      expect(app.pressKey("Escape")).toBe(true)
      expect(app.getByRole("button", { name: "File Actions" }).expanded).toBe(false)
      expect(app.getByRole("button", { name: "File Actions" }).focused).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("supports contextmenu triggerMode and pure LLM accessibility actions", () => {
    let copied = 0
    const app = render(() => (
      <Col padding={16} width={280}>
        <Primitive.Menu>
          <Primitive.Menu.Trigger as={Row} triggerMode="contextmenu" width={200} height={80}>
            <Text text="Canvas Area" />
          </Primitive.Menu.Trigger>
          <Primitive.Menu.Content as={Col} width={160}>
            <Primitive.Menu.Item as={Row} label="Copy" onSelect={() => { copied++ }} height={28}>
              <Text text="Copy" accessibility={false} />
            </Primitive.Menu.Item>
          </Primitive.Menu.Content>
        </Primitive.Menu>
      </Col>
    ))

    try {
      expect(app.queryByRole("menuitem", { name: "Copy" })).toBeNull()
      expect(app.contextMenu({ x: 60, y: 40 })).toBe(true)
      const copyItem = app.getByRole("menuitem", { name: "Copy" })
      expect(app.click(copyItem)).toBe(true)
      expect(copied).toBe(1)
      expect(app.queryByRole("menuitem", { name: "Copy" })).toBeNull()
    } finally {
      app.unmount()
    }

    // Pure LLM accessibility actions test
    let deleted = 0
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
        <Primitive.Menu>
          <Primitive.Menu.Trigger as={Row} ariaLabel="More" width={80} height={28} />
          <Primitive.Menu.Content as={Col} width={160}>
            <Primitive.Menu.Item as={Row} label="Delete" onSelect={() => { deleted++ }} height={28} />
          </Primitive.Menu.Content>
        </Primitive.Menu>
      ))
      flush(0)

      const trigger = nodes.find(n => n.role === "button" && n.label === "More")!
      expect(trigger.expanded).toBe(false)
      expect(scene.performAccessibility({ id: trigger.id, action: "expand" })).toBe(true)
      flush(16)
      expect(nodes.find(n => n.role === "button" && n.label === "More")?.expanded).toBe(true)

      const delItem = nodes.find(n => n.role === "menuitem" && n.label === "Delete")!
      expect(scene.performAccessibility({ id: delItem.id, action: "press" })).toBe(true)
      flush(32)
      expect(deleted).toBe(1)
      expect(nodes.find(n => n.role === "button" && n.label === "More")?.expanded).toBe(false)
    } finally {
      scene.dispose()
    }
  })
})
