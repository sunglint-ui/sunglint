import { expect, test } from "bun:test"
import { Rect, observe, signal } from "@sunglint/ui"
import { createMenuCommands, type NativeMenu } from "../src/platform/desktop"
import { createMenuBar } from "../src/platform/menu-bar"
import { render } from "../../testing/src"

function fixture() {
  const chosen: string[] = []
  const source = signal<readonly NativeMenu<void>[]>([])
  const commands = createMenuCommands<void>(snapshot => { bar.install(snapshot) })
  const bar = createMenuBar(() => 0, (revision, command) => { void commands.select({ revision, command }) })
  let installs = 0
  // As a window does it.
  const stop = observe(() => {
    installs++
    commands.update(source.get(), () => {})
  })
  const app = render(() => [bar.view(), Rect({ grow: 1 })], { size: { width: 400, height: 300 } })
  const item = (label: string, more: { disabled?: boolean } = {}) => ({ label, ...more, onSelect: () => { chosen.push(label) } })
  return { app, bar, source, chosen, item, get installs() { return installs }, dispose() { stop(); app.unmount() } }
}

test("a window installs its menus once, however the menu bar changes", () => {
  const host = fixture()
  try {
    expect([host.installs, host.bar.height()]).toEqual([1, 0])
    host.source.set([{ label: "File", items: [host.item("Save")] }])
    host.bar.activate()
    host.bar.close()
    expect(host.installs).toBe(2)
    expect(host.bar.height()).toBeGreaterThan(0)
  } finally { host.dispose() }
})

test("assistive technology opens a menu, hears its state and chooses from it", () => {
  const host = fixture()
  try {
    host.source.set([{ label: "File", items: [host.item("Save"), host.item("Revert", { disabled: true })] }])
    host.app.flush()
    expect(host.app.getByRole("menuitem", { name: "File" }).expanded).toBe(false)
    host.app.click(host.app.getByRole("menuitem", { name: "File" }))
    host.app.flush()
    expect(host.app.getByRole("menuitem", { name: "File" }).expanded).toBe(true)
    expect(host.app.getByRole("menuitem", { name: "Revert" }).disabled).toBe(true)
    // An update that keeps the menu keeps it open.
    host.source.set([{ label: "File", items: [host.item("Save"), host.item("Revert")] }])
    host.app.flush()
    host.app.click(host.app.getByRole("menuitem", { name: "Revert" }))
    host.app.flush()
    expect(host.chosen).toEqual(["Revert"])
    expect(host.app.queryByRole("menuitem", { name: "Revert" })).toBeNull()
  } finally { host.dispose() }
})
