import {
  Col, For, Overlay, Rect, Row, Show, Text, batch, createOverlayAnchor, interact, signal, untracked, type Child, type OverlayAnchor, type PaintColor,
} from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/host"
import type { WindowEvent } from "../gpu/addon"
import type { MenuGroup, MenuSnapshot } from "./desktop"
import { menuAt, reviseMenus, stepMenus, type MenuInput, type MenuPath, type OpenMenus } from "./menu-navigation"

const barHeight = 28
const rowHeight = 28
const menuPadding = 4

type MenuItem = MenuGroup["items"][number]

/**
 * The menu bar of a window whose desktop has none, as on Wayland. The host still matches the shortcuts, because it turns
 * some of those keys into editing commands before the UI could see them. The bar begins at `top`.
 */
export function createMenuBar(top: () => number, select: (revision: number, command: number) => void) {
  const menus = signal<readonly MenuGroup[]>([])
  const open = signal<OpenMenus | undefined>(undefined)
  let revision = 0
  const anchors = new Map<string, OverlayAnchor>()
  const anchorOf = (path: MenuPath) => {
    const key = path.join("/")
    let anchor = anchors.get(key)
    if (!anchor) anchors.set(key, anchor = createOverlayAnchor())
    return anchor
  }

  function step(input: MenuInput): void {
    const next = stepMenus(menus.get(), open.get(), input)
    if (next.open !== open.get()) open.set(next.open)
    if (next.command !== undefined) select(revision, next.command)
  }

  /** The keyboard focus stays in the content, which is where the command goes. */
  const pointer = (path: MenuPath) => interact(target => [
    target.on("pointerenter", () => step({ type: "hover", path })),
    target.on("pointerdown", event => {
      event.preventDefault()
      if (path.length === 1 && event.button === 0) step({ type: "press", path })
    }),
    target.on("click", () => { if (path.length > 1) step({ type: "press", path }) }),
  ])

  function item(path: MenuPath): Child {
    const parent = path.slice(0, -1), index = path.at(-1)!
    const read = (): MenuItem | undefined => menuAt(menus.get(), parent)?.items[index]
    const kind = read()?.kind
    if (kind === "separator") {
      return createComponent(Col, {
        paddingY: menuPadding, accessibility: false, interact: pointer(path),
        get children() { return Rect({ height: 1, style: { fill: "text/12" }, accessibility: false }) },
      })
    }
    const command = () => {
      const item = read()
      return item?.kind === "command" ? item : undefined
    }
    const label = () => {
      const item = read()
      return item && item.kind !== "separator" ? item.label : ""
    }
    const shortcut = () => {
      const { key, shift } = command() ?? { key: "", shift: false }
      return key && `Ctrl+${shift ? "Shift+" : ""}${key.toUpperCase()}`
    }
    const disabled = () => command()?.enabled === false
    const highlighted = () => {
      const now = open.get()
      return now !== undefined && (path.length > now.path.length ? now.active : now.path[path.length - 1]) === index
    }
    const text = (content: () => string, faint: boolean) => createComponent(Text, {
      get text() { return content() }, fontSize: 13, maxLines: 1,
      get color(): PaintColor { return disabled() ? "text/40" : faint ? "text/60" : "text" },
    })
    return createComponent(Row, {
      height: rowHeight, paddingX: 8, gap: 8, align: "center", anchorRef: anchorOf(path), interact: pointer(path),
      get style() { return { fill: highlighted() ? "text/10" as const : "transparent" as const, radius: 4 } },
      accessibility: () => ({
        role: "menuitem", label: label(), disabled: disabled(),
        checked: command()?.checked, expanded: kind === "submenu" ? isOpen(path) : undefined,
        onPress: () => step({ type: "press", path }),
      }),
      get children() {
        return [
          createComponent(Row, { width: 14, justify: "center", get children() { return text(() => command()?.checked ? "✓" : "", false) } }),
          createComponent(Row, { grow: 1, get children() { return text(label, false) } }),
          createComponent(Row, { padding: { left: 24 }, get children() { return text(() => kind === "submenu" ? "›" : shortcut(), true) } }),
        ]
      },
    })
  }

  function isOpen(path: MenuPath): boolean {
    const now = open.get()
    return now !== undefined && path.every((step, depth) => now.path[depth] === step)
  }

  function panel(path: MenuPath): Child {
    return createComponent(Overlay, {
      open: true, margin: menuPadding,
      placement: {
        kind: "anchor", anchor: anchorOf(path), align: "start",
        ...path.length === 1 ? { side: "bottom", gap: 0 } : { side: "right", gap: 2 },
      },
      style: {
        fill: "background", radius: 8, border: { width: 1, color: "border" },
        shadow: { offsetY: 8, blur: 24, color: "backdrop/40" },
      },
      get children() {
        return createComponent(Col, {
          padding: menuPadding, minWidth: 180, align: "stretch",
          accessibility: () => ({ role: "menu", label: menuAt(menus.get(), path)?.label ?? "" }),
          get children() {
            return createComponent(For<string>, {
              // Each kind of item has views of its own.
              get each() { return menuAt(menus.get(), path)?.items.map((item, index) => `${index}/${item.kind}`) ?? [] },
              children: key => item([...path, parseInt(key)]),
            })
          },
        })
      },
    })
  }

  return {
    /** The room it takes above the content. */
    height: () => menus.get().length > 0 ? barHeight : 0,
    /** Returns whether the height changed. */
    install(snapshot: MenuSnapshot | null): boolean {
      revision = snapshot?.revision ?? 0
      const next = snapshot?.menus ?? []
      // The caller observes the application's menus, not ours.
      return untracked(() => {
        const changed = (menus.get().length > 0) !== (next.length > 0)
        batch(() => {
          menus.set(next)
          open.set(reviseMenus(next, open.get()))
        })
        return changed
      })
    },
    close(): void {
      if (open.get()) open.set(undefined)
    },
    /** F10, once the content did not want it. */
    activate(): void {
      if (!open.get()) step({ type: "key", key: "F10" })
    },
    /** Open menus have the keyboard, so nothing of it reaches the content. */
    receive(event: WindowEvent): boolean {
      if (!open.get()) return false
      if (event.type === "keydown") step({ type: "key", key: event.key })
      return event.type === "keydown" || event.type === "textcommand" || event.type === "textinput" || event.type === "textedit"
    },
    view(): Child {
      const bar = createComponent(Show, {
        get when() { return menus.get().length > 0 },
        get children() {
          return createComponent(Row, {
            height: barHeight, paddingX: 4, shrink: 0, align: "stretch", style: { fill: "text/6" },
            get children() {
              return createComponent(For<number>, {
                get each() { return menus.get().map((_, index) => index) },
                children: index => {
                  const path = [index]
                  const label = () => menus.get()[index]?.label ?? ""
                  return createComponent(Row, {
                    paddingX: 10, align: "center", anchorRef: anchorOf(path), interact: pointer(path),
                    get style() { return { fill: isOpen(path) ? "text/12" as const : "transparent" as const, radius: 4 } },
                    accessibility: () => ({
                      role: "menuitem", label: label(), expanded: isOpen(path), onPress: () => step({ type: "press", path }),
                    }),
                    get children() {
                      return createComponent(Text, { get text() { return label() }, fontSize: 13, maxLines: 1 })
                    },
                  })
                },
              })
            },
          })
        },
      })
      const opened = createComponent(Show, {
        get when() { return open.get() !== undefined },
        get children() {
          return [
            // Keeps the pointer away from the content below, whose keyboard focus must survive.
            createComponent(Overlay, {
              open: true, margin: 0, fill: "both", placement: () => ({ kind: "absolute", x: 0, y: top() + barHeight }), onContextMenu: () => open.set(undefined),
              get children() {
                return createComponent(Col, {
                  grow: 1, accessibility: false,
                  interact: interact(target => target.on("pointerdown", event => {
                    event.preventDefault()
                    open.set(undefined)
                  })),
                })
              },
            }),
            createComponent(For<string>, {
              get each() { return open.get()?.path.map((_, depth) => open.get()!.path.slice(0, depth + 1).join("/")) ?? [] },
              children: key => panel(key.split("/").map(Number)),
            }),
          ]
        },
      })
      return [bar, opened]
    },
  }
}
