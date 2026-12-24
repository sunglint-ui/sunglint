import { batch, signal, type Bounds, type ReadonlySignal, type SafeAreaInsets } from "@sunglint/ui"
import { createSafeArea, emptySafeArea, reserveTitleBarHeight, sameSafeArea } from "@sunglint/ui/host"
import type { WindowCommands } from "../gpu/addon"
import type { AppMenuContext } from "./declarations"

export interface NativeMenu<Context = NativeWindow> {
  label: string
  items: readonly NativeMenuItem<Context>[]
}

export type NativeMenuItem<Context = NativeWindow> = NativeMenu<Context> | { type: "separator" } | ({
  label: string
  disabled?: boolean
  checked?: boolean
  /** A letter or digit with Command on macOS and Ctrl elsewhere. */
  shortcut?: { key: string; shift?: boolean }
} & (
  | { onSelect: (context: Context) => void | Promise<void>; command?: never }
  | { command: string; onSelect?: never }
))

export type MenuStore<Context = AppMenuContext> = ReadonlySignal<readonly NativeMenu<Context>[]>
export type MenuSource<Context = AppMenuContext> = readonly NativeMenu<Context>[] | MenuStore<Context>

interface FileDialogOptions {
  title?: string
  /** Filename extensions such as "txt" and "json". */
  extensions?: readonly string[]
}

export interface OpenFileDialogOptions extends FileDialogOptions {
  multiple?: boolean
  directories?: boolean
}

export interface SaveFileDialogOptions extends FileDialogOptions {
  defaultName?: string
}

export interface WindowLifecycle {
  readonly id: number
  /**
   * Resolves once the window has closed, and rejects if an error in its content closed it. Waiting for this promise,
   * or for the one `close()` returns, makes you responsible for that error. Otherwise it ends the application.
   */
  readonly closed: Promise<void>
  show(): void
  hide(): void
  focus(): void
  minimize(): void
  unminimize(): void
  maximize(): void
  unmaximize(): void
  setFullscreen(fullscreen: boolean): void
  close(): Promise<void>
}

export interface WindowTitleBarMetrics {
  readonly left: number
  readonly right: number
  readonly height: number
  /** The rectangle the window controls occupy, in window points. */
  readonly controls?: Bounds
}

export type WindowBackgroundMaterial = "sidebar"

export interface NativeWindow extends WindowLifecycle {
  /** Reactive window focus state (key window on macOS / active focus on Windows). */
  readonly focused: ReadonlySignal<boolean>
  /** Reactive window visibility state (shown and unoccluded/unminimized). */
  readonly visible: ReadonlySignal<boolean>
  /** Reactive minimized state. */
  readonly minimized: ReadonlySignal<boolean>
  /** Reactive maximized (Windows) / zoomed (macOS) state. */
  readonly maximized: ReadonlySignal<boolean>
  /** Reactive fullscreen state. */
  readonly fullscreen: ReadonlySignal<boolean>
  /** Reactive background material supported by both the window host and its renderer. */
  readonly backgroundMaterial?: WindowBackgroundMaterial
  /** Space reserved for system window controls, in window points. */
  readonly titleBar: ReadonlySignal<WindowTitleBarMetrics>
  /** Insets that keep content clear of the window controls. Views read the same value with useSafeArea(). */
  readonly safeArea: ReadonlySignal<SafeAreaInsets>
  /** Show or hide the native window controls (traffic lights / caption buttons) on a frameless window. */
  setWindowControlsVisible(visible: boolean): void
  setMenuBar(menus: readonly NativeMenu[]): void
  /** Returns selected paths, or null when the dialog is cancelled. */
  openFileDialog(options?: OpenFileDialogOptions): Promise<string[] | null>
  /** Returns the destination path. The caller writes the file. */
  saveFileDialog(options?: SaveFileDialogOptions): Promise<string | null>
}

export type FileDialogRequest =
  | ({ mode: "open" } & OpenFileDialogOptions)
  | ({ mode: "save" } & SaveFileDialogOptions)

export interface MenuSnapshot {
  revision: number
  menus: readonly MenuGroup[]
}

export interface MenuGroup {
  kind: "submenu"
  label: string
  items: readonly (MenuGroup | { kind: "separator" } | {
    kind: "command"
    label: string
    command: number
    enabled: boolean
    checked: boolean
    key: string
    shift: boolean
  })[]
}

export type DesktopEvent =
  | { type: "menuselect"; revision: number; command: number }
  | { type: "filedialog"; id: number; paths: string[] | null; error?: string }

export function menuItems<Context>(source: MenuSource<Context>): readonly NativeMenu<Context>[] {
  return "get" in source ? source.get() : source
}

export function createMenuCommands<Owner>(
  install: (snapshot: MenuSnapshot) => void,
  dispatchCommand?: (command: string, owner: Owner) => Promise<void>,
) {
  type Action = (owner: Owner) => void | Promise<void>
  let revision = 0
  let commands: readonly (Action | undefined)[] = []

  return {
    update<Context>(menus: readonly NativeMenu<Context>[], context: (owner: Owner) => Context): void {
      const actions: (Action | undefined)[] = [undefined]
      const shortcuts = new Set<string>()
      function group(menu: NativeMenu<Context>, depth = 1): MenuGroup {
        if (depth > 16) throw new Error("Menu bars support up to 16 levels.")
        return {
          kind: "submenu",
          label: menu.label,
          items: menu.items.map(item => {
            if ("items" in item) return group(item, depth + 1)
            if ("type" in item) return { kind: "separator" }
            const command = actions.length
            if (command > 65535) throw new Error("Too many menu commands.")
            const enabled = !item.disabled
            const key = item.shortcut?.key.toLowerCase() ?? ""
            const shift = item.shortcut?.shift ?? false
            if (item.shortcut && !/^[a-z0-9]$/.test(key)) {
              throw new Error("Menu shortcuts require a single letter or digit.")
            }
            if (key && enabled) {
              const shortcut = (shift ? "+" : "") + key
              if (shortcuts.has(shortcut)) throw new Error(`Duplicate menu shortcut "${shortcut}".`)
              shortcuts.add(shortcut)
            }
            const commandName = item.command
            const action = commandName === undefined
              ? (owner: Owner) => item.onSelect(context(owner))
              : (owner: Owner) => dispatchCommand?.(commandName, owner)
            actions.push(enabled ? action : undefined)
            return { kind: "command", label: item.label, command, enabled, checked: item.checked ?? false, key, shift }
          }),
        }
      }
      const next = revision + 1
      install({ revision: next, menus: menus.map(menu => group(menu)) })
      commands = actions
      revision = next
    },
    select(event: { revision: number; command: number }, owner: Owner): void | Promise<void> {
      if (event.revision === revision) return commands[event.command]?.(owner)
    },
    clear() { commands = [] },
  }
}

export const emptyTitleBar: WindowTitleBarMetrics = { left: 0, right: 0, height: 0 }

export function createDesktop(
  addon: Pick<WindowCommands, "setWindowMenu" | "showFileDialog">,
  lifecycle: WindowLifecycle,
  dispatchCommand?: (command: string, window: NativeWindow) => Promise<void>,
  onControlsVisible?: (visible: boolean) => void,
) {
  let closed = false
  const focused = signal(false)
  const visible = signal(false)
  const minimized = signal(false)
  const maximized = signal(false)
  const fullscreen = signal(false)
  const backgroundMaterial = signal<WindowBackgroundMaterial | undefined>(undefined)
  const titleBar = signal<WindowTitleBarMetrics>(emptyTitleBar)
  const safeArea = createSafeArea()
  let nativeInsets = emptySafeArea
  let reservedHeight: number | undefined
  const menu = createMenuCommands<NativeWindow>(snapshot => addon.setWindowMenu(snapshot), dispatchCommand)
  let hasOwnMenuBar = false
  let requestId = 0
  let pending: {
    id: number
    resolve(paths: string[] | null): void
    reject(error: Error): void
  } | undefined

  function show(options: FileDialogRequest): Promise<string[] | null> {
    if (closed) return Promise.resolve(null)
    if (pending) return Promise.reject(new Error("A file dialog is already open."))
    return new Promise((resolve, reject) => {
      const id = ++requestId
      pending = { id, resolve, reject }
      try {
        addon.showFileDialog(id, options)
      } catch (error) {
        pending = undefined
        reject(error)
      }
    })
  }

  function setMenu<Context>(menus: readonly NativeMenu<Context>[], context: (window: NativeWindow) => Context): void {
    if (closed) throw new Error("The native window is closed.")
    menu.update(menus, context)
    hasOwnMenuBar = false
  }

  const window: NativeWindow = {
    ...lifecycle,
    focused,
    visible,
    minimized,
    maximized,
    fullscreen,
    get backgroundMaterial() { return backgroundMaterial.get() },
    titleBar,
    safeArea,
    setWindowControlsVisible: visible => onControlsVisible?.(visible),
    setMenuBar: menus => {
      setMenu(menus, window => window)
      hasOwnMenuBar = true
    },
    openFileDialog: options => show({ ...options, mode: "open" }),
    async saveFileDialog(options) {
      const paths = await show({ ...options, mode: "save" })
      return paths?.[0] ?? null
    },
  }

  return {
    window, setMenu,
    /** Whether the current menu bar came from `window.setMenuBar`. */
    get hasOwnMenuBar() { return hasOwnMenuBar },
    setState(next: { focused: boolean; visible: boolean; minimized: boolean; maximized: boolean; fullscreen: boolean }) {
      batch(() => {
        if (focused.get() !== next.focused) focused.set(next.focused)
        if (visible.get() !== next.visible) visible.set(next.visible)
        if (minimized.get() !== next.minimized) minimized.set(next.minimized)
        if (maximized.get() !== next.maximized) maximized.set(next.maximized)
        if (fullscreen.get() !== next.fullscreen) fullscreen.set(next.fullscreen)
      })
    },
    setBackgroundMaterial(material?: WindowBackgroundMaterial) { backgroundMaterial.set(material) },
    setTitleBar(next = emptyTitleBar, height?: number) {
      const insets = safeAreaFromTitleBar(next)
      const nativeChanged = !sameSafeArea(insets, nativeInsets)
      if (!nativeChanged && height === reservedHeight) return
      nativeInsets = insets
      reservedHeight = height
      batch(() => {
        if (nativeChanged) titleBar.set(next)
        safeArea.update(reserveTitleBarHeight(insets, height))
      })
    },
    clearMenu() {
      addon.setWindowMenu(null)
      menu.clear()
      hasOwnMenuBar = false
    },
    receive(event: DesktopEvent): void | Promise<void> {
      if (event.type === "menuselect") {
        return menu.select(event, window)
      } else if (pending?.id === event.id) {
        const request = pending
        pending = undefined
        if (event.error !== undefined) request.reject(new Error(event.error))
        else request.resolve(event.paths)
      }
    },
    dispose() {
      closed = true
      menu.clear()
      pending?.resolve(null)
      pending = undefined
    },
  }
}

/** A window whose content extends under the title bar keeps the band's height clear at the top. */
export function safeAreaFromTitleBar({ left, right, height, controls }: WindowTitleBarMetrics): SafeAreaInsets {
  if (height <= 0 && left <= 0 && right <= 0) return emptySafeArea
  return { top: height, right: 0, bottom: 0, left: 0, titleBar: { height, left, right }, ...controls && { controls } }
}
