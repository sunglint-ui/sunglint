import { createContext, onCleanup, splitProps, useContext, type Child, type Size } from "@sunglint/ui"
import { captureContext, createComponent, createHostBinding, type ContextSnapshot } from "@sunglint/ui/host"
import type { NativeApp } from "./application"
import type { CommandHandler, CommandOptions, NativeShortcutSource, createCommands } from "./commands"
import type { MenuSource, NativeWindow } from "./desktop"
import type { NativeWindowOptions } from "./window"

export interface AppMenuContext {
  readonly app: NativeApp
  readonly window: NativeWindow | undefined
}

export interface WindowMenuContext extends AppMenuContext {
  readonly window: NativeWindow
}

export interface UseWindowOptions extends Partial<Omit<
  NativeWindowOptions, "width" | "height" | "menuBar" | "frameless" | "sceneId" | "backgroundMaterial" | "overlayOutpaint"
>> {
  /** Initial content size in points. The host reports actual size through onResize. */
  size?: Readonly<Size>
  menu?: MenuSource<WindowMenuContext>
}

export interface WindowProps extends UseWindowOptions {
  id: string
  /** Extend content into the title bar when the window is created. */
  frameless?: boolean
  /** Optional background material selected when the window is created. */
  backgroundMaterial?: NativeWindowOptions["backgroundMaterial"]
  /** Render overlays into a separate transparent native child surface so they can out-paint beyond the window. */
  overlayOutpaint?: boolean
  /** Whether the window is open. Pair it with `onOpenChange`; the application reports closes and opens through it. */
  open?: boolean
  onOpenChange?(open: boolean): void
  children?: Child
}

export interface TrayWindowProps extends Omit<WindowProps, "open" | "menu" | "frameless" | "backgroundMaterial"> {
  /** Label shown with the system tray icon. Defaults to the application name. */
  tooltip?: string
}

export interface WindowDeclaration extends Omit<WindowProps, "children"> {
  /** Builds the window's content. It runs in the window's own scene, so its host nodes belong to that window. */
  readonly view: () => Child
  /** The contexts the declaring tree provides. The window's content inherits them in its own scene. */
  readonly context?: ContextSnapshot
  readonly tray?: { tooltip?: string }
}

export interface UseAppOptions {
  menu?: MenuSource<AppMenuContext>
  shortcuts?: NativeShortcutSource
}

export interface ApplicationProps {
  mainWindow: string
  children?: Child
}

export interface AppBindings {
  setMenu(owner: object, menu?: MenuSource<AppMenuContext>): void
  setShortcuts(owner: object, shortcuts?: NativeShortcutSource): void
  setMainWindow(owner: object, id?: string): void
  setWindow(owner: object, props?: WindowDeclaration): void
}

export interface AppContextValue {
  readonly app: NativeApp
  readonly commands: ReturnType<typeof createCommands>
  readonly bindings?: AppBindings
}

export const AppContext = createContext<AppContextValue | undefined>(undefined)
export const WindowContext = createContext<{
  window: NativeWindow
  setOptions(owner: object, options?: UseWindowOptions): void
} | undefined>(undefined)

export function useApp(options?: UseAppOptions): NativeApp {
  const context = useContext(AppContext)
  if (!context) throw new Error("Use useApp() in a native application or window.")
  const { bindings } = context
  if (options && !bindings) throw new Error("Configure useApp() in the application tree.")
  createHostBinding(owner => {
    bindings?.setMenu(owner, options?.menu)
    bindings?.setShortcuts(owner, options?.shortcuts)
  }, owner => {
    bindings?.setMenu(owner)
    bindings?.setShortcuts(owner)
  })
  return context.app
}

/** Subscribe to an application command for this component's lifetime. */
export function useCommand(command: string, handler: CommandHandler, options?: CommandOptions): void {
  const context = useContext(AppContext)
  if (!context) throw new Error("Use useCommand() in a native application or window.")
  const window = useContext(WindowContext)?.window
  onCleanup(context.commands.subscribe(command, { handler, options, window }))
}

export function useWindow(options?: UseWindowOptions): NativeWindow {
  const context = useContext(WindowContext)
  if (!context) throw new Error("Use useWindow() in a native window component.")
  createHostBinding(owner => context.setOptions(owner, options), owner => context.setOptions(owner))
  return context.window
}

export function Application(props: ApplicationProps): Child {
  const bindings = useContext(AppContext)?.bindings
  if (!bindings) throw new Error("Declare <Application> in runNativeApp().")
  createHostBinding(owner => bindings.setMainWindow(owner, props.mainWindow), owner => bindings.setMainWindow(owner))
  return () => props.children
}

function useWindowDeclaration(props: WindowProps, tray?: () => WindowDeclaration["tray"]): void {
  const bindings = useContext(AppContext)?.bindings
  if (!bindings) throw new Error("Declare <Window> and <TrayWindow> in the application tree.")
  // The children are not read here: they must be created in the window's own scene, so the declaration carries a
  // stable factory instead. Its identity tells the window whether its content changed.
  const [content, options] = splitProps(props, ["children"])
  const view = () => content.children
  const context = captureContext()
  createHostBinding(
    owner => bindings.setWindow(owner, { ...options, view, context, tray: tray?.() }),
    owner => bindings.setWindow(owner),
  )
}

export function Window(props: WindowProps): Child {
  useWindowDeclaration(props)
  return null
}

export function TrayWindow(props: TrayWindowProps): Child {
  const [local, rest] = splitProps(props, ["tooltip"])
  useWindowDeclaration(rest, () => ({ tooltip: local.tooltip }))
  return null
}

export function desktopView(application: { mainWindow: string; createView(): Child }): () => Child {
  return () => createComponent(Application, {
    mainWindow: application.mainWindow,
    get children() { return application.createView() },
  })
}
