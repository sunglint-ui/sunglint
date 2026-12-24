/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Spacer, Text, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import {
  ContextMenu, ContextMenuCheckboxItem, ContextMenuContent, ContextMenuItem,
  ContextMenuLabel, ContextMenuSeparator, ContextMenuTrigger,
} from "../src"

describe("ContextMenu", () => {
  test("opens on right-click at pointer position, triggers items, toggles checkbox items, and dismisses via Escape or outside click", () => {
    const actions: string[] = []
    const [locked, setLocked] = createSignal(false)

    const app = render(() => (
      <Col width={480} height={360} padding={20}>
        <ContextMenu>
          <ContextMenuTrigger>
            <Row width={280} height={140} padding={16}>
              <Text text="Right-click canvas" />
            </Row>
          </ContextMenuTrigger>
          <ContextMenuContent width={200}>
            <ContextMenuLabel>Layer</ContextMenuLabel>
            <ContextMenuItem onSelect={() => actions.push("copy")}>
              Copy
              <Spacer />
              <Text text="⌘C" accessibility={false} class="text-xs font-mono text-muted-text" />
            </ContextMenuItem>
            <ContextMenuItem disabled onSelect={() => actions.push("paste")}>Paste</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuCheckboxItem checked={locked()} onChange={setLocked}>Lock Layer</ContextMenuCheckboxItem>
            <ContextMenuItem destructive onSelect={() => actions.push("delete")}>Delete</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </Col>
    ))
    try {
      expect(app.queryByRole("menuitem", { name: "Copy" })).toBeNull()

      // Right-click inside trigger area
      expect(app.contextMenu({ x: 80, y: 60 })).toBe(true)
      expect(app.getByRole("menuitem", { name: "Copy" })).toBeDefined()
      expect(app.getByRole("menuitem", { name: "Paste" }).disabled).toBe(true)

      // Disabled item ignores clicks
      app.click(app.getByRole("menuitem", { name: "Paste" }))
      expect(actions).toEqual([])

      // Checkbox item toggles without closing
      expect(app.click(app.getByRole("menuitem", { name: "Lock Layer" }))).toBe(true)
      expect(locked()).toBe(true)
      expect(app.getByRole("menuitem", { name: "Lock Layer" }).checked).toBe(true)

      // ArrowDown from hovered "Lock Layer" -> "Delete", Enter selects it and closes
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(actions).toEqual(["delete"])
      app.advanceTime(200)
      expect(app.queryByRole("menuitem", { name: "Copy" })).toBeNull()

      // Re-open, Home -> "Copy", Enter activates "Copy"
      expect(app.contextMenu({ x: 90, y: 70 })).toBe(true)
      expect(app.pressKey("Home")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(actions).toEqual(["delete", "copy"])
      app.advanceTime(200)

      // Re-open and dismiss via Escape
      expect(app.contextMenu({ x: 90, y: 70 })).toBe(true)
      expect(app.queryByRole("menuitem", { name: "Delete" })).not.toBeNull()
      expect(app.pressKey("Escape")).toBe(true)
      app.advanceTime(200)
      expect(app.queryByRole("menuitem", { name: "Delete" })).toBeNull()

      // Re-open and dismiss via outside click
      expect(app.contextMenu({ x: 90, y: 70 })).toBe(true)
      app.click({ x: 460, y: 340 })
      app.advanceTime(200)
      expect(app.queryByRole("menuitem", { name: "Delete" })).toBeNull()
    } finally {
      app.unmount()
    }
  })
})
