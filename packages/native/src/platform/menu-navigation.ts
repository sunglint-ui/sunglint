import type { MenuGroup } from "./desktop"

/** Item numbers from the menu bar down. The first one names a menu of the bar. */
export type MenuPath = readonly number[]

export interface OpenMenus {
  /** The innermost open menu. The menus above it are open as well. */
  readonly path: MenuPath
  /** The item of the innermost menu that Enter would choose. */
  readonly active?: number
}

export type MenuInput =
  | { type: "key"; key: string }
  | { type: "hover" | "press"; path: MenuPath }

export interface MenuStep {
  readonly open?: OpenMenus
  readonly command?: number
}

type MenuItem = MenuGroup["items"][number]

export function menuAt(menus: readonly MenuGroup[], path: MenuPath): MenuGroup | undefined {
  let menu: MenuGroup | undefined = menus[path[0] ?? -1]
  for (const index of path.slice(1)) {
    const item: MenuItem | undefined = menu?.items[index]
    menu = item?.kind === "submenu" ? item : undefined
  }
  return menu
}

const selectable = (item: MenuItem | undefined): boolean =>
  item !== undefined && (item.kind === "submenu" || (item.kind === "command" && item.enabled))

/** The next selectable item in a direction, around the end. The search starts beside `from`. */
function next(items: readonly MenuItem[], from: number, direction: 1 | -1): number | undefined {
  for (let step = 1; step <= items.length; step++) {
    const index = (((from + direction * step) % items.length) + items.length) % items.length
    if (selectable(items[index])) return index
  }
}

function openAt(menus: readonly MenuGroup[], path: MenuPath): OpenMenus {
  return { path, active: next(menuAt(menus, path)?.items ?? [], -1, 1) }
}

function choose(menus: readonly MenuGroup[], { path, active }: OpenMenus): MenuStep {
  const item = active === undefined ? undefined : menuAt(menus, path)?.items[active]
  if (item?.kind === "submenu") return { open: openAt(menus, [...path, active!]) }
  if (item?.kind === "command" && item.enabled) return { command: item.command }
  return { open: { path, active } }
}

function pressKey(menus: readonly MenuGroup[], open: OpenMenus, key: string): MenuStep {
  const { path, active } = open
  const items = menuAt(menus, path)?.items ?? []
  const beside = (direction: 1 | -1): MenuStep =>
    ({ open: openAt(menus, [(path[0]! + direction + menus.length) % menus.length]) })
  const move = (from: number, direction: 1 | -1): MenuStep => ({ open: { path, active: next(items, from, direction) } })
  const leave: OpenMenus | undefined = path.length > 1 ? { path: path.slice(0, -1), active: path.at(-1) } : undefined

  switch (key) {
    case "ArrowDown": return move(active ?? -1, 1)
    case "ArrowUp": return move(active ?? items.length, -1)
    case "Home": return move(-1, 1)
    case "End": return move(items.length, -1)
    case "ArrowRight": return active !== undefined && items[active]?.kind === "submenu" ? choose(menus, open) : beside(1)
    case "ArrowLeft": return leave ? { open: leave } : beside(-1)
    case "Escape": return { open: leave }
    case "Enter": case " ": return choose(menus, open)
    case "F10": case "Tab": return {}
    default: return { open }
  }
}

/** What the open menus become. Only F10 and a press on the bar open closed ones. */
export function stepMenus(menus: readonly MenuGroup[], open: OpenMenus | undefined, input: MenuInput): MenuStep {
  if (input.type === "key") {
    if (open) return pressKey(menus, open, input.key)
    return input.key === "F10" && menus.length > 0 ? { open: openAt(menus, [0]) } : {}
  }
  const { type, path } = input
  if (path.length === 1) {
    if (type === "press") return open?.path[0] === path[0] ? {} : { open: { path } }
    return { open: open && open.path[0] !== path[0] ? { path } : open }
  }
  if (!open) return {}
  const parent = path.slice(0, -1), index = path.at(-1)!
  const item = menuAt(menus, parent)?.items[index]
  if (item?.kind === "submenu") {
    const inside = path.every((step, depth) => open.path[depth] === step)
    return { open: inside ? open : { path } }
  }
  const active = selectable(item) ? index : undefined
  return type === "press" && active !== undefined ? choose(menus, { path: parent, active }) : { open: { path: parent, active } }
}

/** Keeps menus open through an update that leaves them in place. */
export function reviseMenus(menus: readonly MenuGroup[], open: OpenMenus | undefined): OpenMenus | undefined {
  const menu = open && menuAt(menus, open.path)
  if (!menu) return undefined
  return open.active === undefined || selectable(menu.items[open.active]) ? open : { path: open.path }
}
