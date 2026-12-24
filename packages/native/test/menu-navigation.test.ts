import { expect, test } from "bun:test"
import type { MenuGroup } from "../src/platform/desktop"
import { menuAt, reviseMenus, stepMenus, type MenuInput, type MenuPath, type OpenMenus } from "../src/platform/menu-navigation"

type Item = MenuGroup["items"][number]

const command = (id: number, enabled = true): Item =>
  ({ kind: "command", label: `c${id}`, command: id, enabled, checked: false, key: "", shift: false })
const separator: Item = { kind: "separator" }
const menu = (...items: Item[]): MenuGroup => ({ kind: "submenu", label: "Menu", items })

const bars: readonly (readonly MenuGroup[])[] = [
  [],
  [menu()],
  [menu(command(1, false), separator)],
  [
    menu(command(1), separator, menu(command(2), command(3, false), menu(command(4))), command(5, false)),
    menu(),
    menu(separator, menu(), menu(command(6, false)), command(7)),
  ],
]
const keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " ", "Escape", "F10", "Tab", "a"]

function entries(menus: readonly MenuGroup[]): MenuPath[] {
  const inside = (menu: MenuGroup, path: MenuPath): MenuPath[] => [path, ...menu.items.flatMap((item, index) =>
    item.kind === "submenu" ? inside(item, [...path, index]) : [[...path, index]])]
  return menus.flatMap((menu, index) => inside(menu, [index]))
}

function commands(menus: readonly MenuGroup[]): number[] {
  const inside = (item: Item): number[] =>
    item.kind === "submenu" ? item.items.flatMap(inside) : item.kind === "command" && item.enabled ? [item.command] : []
  return menus.flatMap(inside)
}

/** Every state these inputs lead to, and every command they choose on the way. */
function explore(menus: readonly MenuGroup[], inputs: readonly MenuInput[], check: (open: OpenMenus | undefined, input: MenuInput) => void) {
  const seen = new Map<string, OpenMenus | undefined>([["", undefined]])
  const chosen = new Set<number>()
  for (const open of seen.values()) {
    for (const input of inputs) {
      check(open, input)
      const next = stepMenus(menus, open, input)
      if (next.command !== undefined) chosen.add(next.command)
      seen.set(next.open ? JSON.stringify(next.open) : "", next.open)
    }
  }
  return { states: [...seen.values()], chosen: [...chosen].sort() }
}

function expectValid(menus: readonly MenuGroup[], open: OpenMenus | undefined): void {
  if (!open) return
  const items = menuAt(menus, open.path)?.items
  expect(items).toBeDefined()
  if (open.active === undefined) return
  const item = items![open.active]!
  expect(item.kind === "submenu" || (item.kind === "command" && item.enabled)).toBe(true)
}

const keyInputs = keys.map((key): MenuInput => ({ type: "key", key }))
const pointerInputs = (menus: readonly MenuGroup[]) =>
  entries(menus).flatMap((path): MenuInput[] => [{ type: "hover", path }, { type: "press", path }])

test("every input leaves open menus that exist and an item that can be chosen", () => {
  for (const menus of bars) {
    const { states } = explore(menus, [...keyInputs, ...pointerInputs(menus)], (open, input) => {
      const next = stepMenus(menus, open, input)
      expectValid(menus, next.open)
      if (next.command !== undefined) {
        // Only an enabled command, only from an open menu, and the menus close.
        expect(commands(menus)).toContain(next.command)
        expect(open !== undefined && next.open === undefined && input.type !== "hover").toBe(true)
      }
      if (!open && input.type === "hover") expect(next.open).toBeUndefined()
    })
    for (const start of states) {
      let open = start
      for (let step = start?.path.length ?? 0; step > 0; step--) open = stepMenus(menus, open, { type: "key", key: "Escape" }).open
      expect(open).toBeUndefined()
      for (const revised of bars) expectValid(revised, reviseMenus(revised, start))
      expect(reviseMenus(menus, start)).toEqual(start)
    }
  }
})

test("the keyboard alone and the pointer alone reach every enabled command", () => {
  for (const menus of bars) {
    expect(explore(menus, keyInputs, () => {}).chosen).toEqual(commands(menus).sort())
    expect(explore(menus, pointerInputs(menus), () => {}).chosen).toEqual(commands(menus).sort())
  }
})

test("a second press on an open menu closes it, and Left returns to the item that opened a submenu", () => {
  const menus = bars[3]!
  const press: MenuInput = { type: "press", path: [0] }
  const opened = stepMenus(menus, undefined, press).open
  expect(opened).toEqual({ path: [0] })
  expect(stepMenus(menus, opened, press).open).toBeUndefined()
  expect(stepMenus(menus, { path: [0, 2], active: 0 }, { type: "key", key: "ArrowLeft" }).open).toEqual({ path: [0], active: 2 })
})
