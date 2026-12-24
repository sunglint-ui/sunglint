/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Spacer, Text, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import {
  Button, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "../src"

describe("DropdownMenu", () => {
  test("opens on click, selects items, toggles checkbox items, ignores disabled, and dismisses on outside click or Escape", () => {
    const selected: string[] = []
    const [showGrid, setShowGrid] = createSignal(true)

    const app = render(() => (
      <Col width={480} height={360} padding={24}>
        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button>Actions</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent width={220}>
            <DropdownMenuLabel>Document</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => selected.push("duplicate")}>
              Duplicate
              <Spacer />
              <Text text="⌘D" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuItem>
            <DropdownMenuItem disabled onSelect={() => selected.push("archive")}>Archive</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={showGrid()} onChange={setShowGrid}>Show Grid</DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={() => selected.push("delete")}>Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </Col>
    ))
    try {
      expect(app.queryByRole("menuitem", { name: "Duplicate" })).toBeNull()

      // Open menu
      expect(app.click(app.getByRole("button", { name: "Actions" }))).toBe(true)
      expect(app.getByRole("menuitem", { name: "Duplicate" })).toBeDefined()
      expect(app.getByRole("menuitem", { name: "Archive" }).disabled).toBe(true)
      expect(app.getByRole("menuitem", { name: "Show Grid" }).checked).toBe(true)

      // Disabled item does nothing and keeps menu open
      app.click(app.getByRole("menuitem", { name: "Archive" }))
      expect(selected).toEqual([])
      expect(app.queryByRole("menuitem", { name: "Duplicate" })).not.toBeNull()

      // Checkbox item toggles without closing by default
      expect(app.click(app.getByRole("menuitem", { name: "Show Grid" }))).toBe(true)
      expect(showGrid()).toBe(false)
      expect(app.getByRole("menuitem", { name: "Show Grid" }).checked).toBe(false)

      // Normal item triggers onSelect and closes menu
      expect(app.click(app.getByRole("menuitem", { name: "Duplicate" }))).toBe(true)
      expect(selected).toEqual(["duplicate"])
      app.advanceTime(200)
      expect(app.queryByRole("menuitem", { name: "Duplicate" })).toBeNull()

      // Re-open and dismiss via outside click
      expect(app.click(app.getByRole("button", { name: "Actions" }))).toBe(true)
      expect(app.queryByRole("menuitem", { name: "Delete" })).not.toBeNull()
      app.click({ x: 460, y: 340 })
      app.advanceTime(200)
      expect(app.queryByRole("menuitem", { name: "Delete" })).toBeNull()

      // Re-open and dismiss via Escape
      expect(app.click(app.getByRole("button", { name: "Actions" }))).toBe(true)
      expect(app.pressKey("Escape")).toBe(true)
      app.advanceTime(200)
      expect(app.queryByRole("menuitem", { name: "Delete" })).toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("navigates menu items with ArrowDown/ArrowUp/Home/End/Enter skipping disabled items", () => {
    const picked: string[] = []

    const app = render(() => (
      <Col width={420} height={320} padding={20}>
        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button>Menu</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={() => picked.push("first")}>First</DropdownMenuItem>
            <DropdownMenuItem disabled onSelect={() => picked.push("skipped")}>Skipped</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => picked.push("second")}>Second</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => picked.push("third")}>Third</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </Col>
    ))
    try {
      expect(app.click(app.getByRole("button", { name: "Menu" }))).toBe(true)

      // ArrowDown -> First, ArrowDown -> skips Skipped -> Second, Enter selects Second
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(picked).toEqual(["second"])

      // Re-open, End -> Third, Home -> First, ArrowUp wraps -> Third, Space activates Third
      app.advanceTime(200)
      expect(app.click(app.getByRole("button", { name: "Menu" }))).toBe(true)
      expect(app.pressKey("End")).toBe(true)
      expect(app.pressKey("Home")).toBe(true)
      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(app.pressKey(" ")).toBe(true)
      expect(picked).toEqual(["second", "third"])
    } finally {
      app.unmount()
    }
  })
})
