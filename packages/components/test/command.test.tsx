/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import { Button, Command, CommandDialog, type CommandItem } from "../src"

describe("Command & CommandDialog", () => {
  test("filters grouped commands, navigates with arrows skipping disabled items, and runs selected item", () => {
    const ran: string[] = []
    const items: readonly CommandItem[] = [
      { id: "new-file", label: "New File", group: "File", shortcut: ["⌘", "N"], onSelect: () => ran.push("new-file") },
      { id: "locked", label: "Deploy Production", group: "File", disabled: true, onSelect: () => ran.push("locked") },
      { id: "theme", label: "Toggle Dark Theme", group: "Preferences", keywords: ["appearance"], onSelect: () => ran.push("theme") },
      { id: "reload", label: "Reload Shaders", group: "Developer", onSelect: () => ran.push("reload") },
    ]

    const app = render(() => (
      <Col width={480} height={360} padding={16}>
        <Command items={items} />
      </Col>
    ))
    try {
      expect(app.queryByRole("option", { name: "New File" })).not.toBeNull()
      expect(app.queryByRole("option", { name: "Toggle Dark Theme" })).not.toBeNull()

      // ArrowDown skips disabled "Deploy Production" -> highlights "Toggle Dark Theme"
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("option", { name: "Toggle Dark Theme" }).selected).toBe(true)

      // Enter runs highlighted command
      expect(app.pressKey("Enter")).toBe(true)
      expect(ran).toEqual(["theme"])

      // Filter by keyword "appearance" -> only Toggle Dark Theme remains
      expect(app.typeText("appearance")).toBe(true)
      expect(app.queryByRole("option", { name: "Toggle Dark Theme" })).not.toBeNull()
      expect(app.queryByRole("option", { name: "Reload Shaders" })).toBeNull()

      // Filter with no matches shows empty state
      expect(app.typeText("zzzz")).toBe(true)
      expect(app.queryByLabel("No commands found.")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("CommandDialog opens modal, executes command and auto-closes, and dismisses via Escape", () => {
    const [open, setOpen] = createSignal(false)
    let picked = ""
    const items: readonly CommandItem[] = [
      { id: "settings", label: "Open Settings", shortcut: ["⌘", ","] },
      { id: "docs", label: "Search Documentation" },
    ]

    const app = render(() => (
      <Col width={600} height={420} padding={20}>
        <Button onPress={() => setOpen(true)}>Open Palette</Button>
        <CommandDialog
          open={open()}
          onOpenChange={setOpen}
          items={items}
          onSelect={item => { picked = item.id }}
        />
      </Col>
    ))
    try {
      expect(app.click(app.getByRole("button", { name: "Open Palette" }))).toBe(true)
      expect(open()).toBe(true)
      const searchBefore = app.getByRole("textbox", { name: "Command search" }).bounds.y
      expect(app.queryByRole("option", { name: "Open Settings" })).not.toBeNull()

      // Filtering to zero matches must keep the dialog height and search input Y position steady
      expect(app.typeText("zzzz")).toBe(true)
      expect(app.queryByLabel("No commands found.")).not.toBeNull()
      expect(app.getByRole("textbox", { name: "Command search" }).bounds.y).toBe(searchBefore)

      // Clear search, then type "doc" + Enter -> runs "docs" and auto-closes modal
      expect(app.click(app.getByRole("button", { name: "Clear search" }))).toBe(true)
      expect(app.typeText("doc")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(picked).toBe("docs")
      expect(open()).toBe(false)
      app.advanceTime(200)

      // Re-open and close via Escape
      expect(app.click(app.getByRole("button", { name: "Open Palette" }))).toBe(true)
      expect(open()).toBe(true)
      expect(app.pressKey("Escape")).toBe(true)
      expect(open()).toBe(false)
    } finally {
      app.unmount()
    }
  })
})
