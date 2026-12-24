import { advanceTo, breathe } from "./clock"
import { Window, Application } from "@sunglint/native/app"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import type { Child } from "@sunglint/ui"
import { loadWindowAddon, type WindowAddon, type WindowEvent } from "../../../packages/native/src/gpu/addon"
import { MetalPresenter } from "../../../packages/native/src/metal"
import { createApplication } from "../../../packages/native/src/platform/application"

export interface StudioOptions { width: number; height: number; scale: number }

/** The desktop host with everything but its window: the same text, input and Metal renderer, drawing into memory. */
export async function openStudio(view: () => Child, { width, height, scale }: StudioOptions) {
  const native = loadWindowAddon("macos")
  const ignore = () => {}
  let window = 0, failure: unknown
  const opened = (id: number) => { window = id }
  const replaced: Partial<WindowAddon> = {
    initApp: ignore, runApp: ignore, stopApp: ignore, subscribeApp: ignore, unsubscribeApp: ignore, setAppMenu: ignore,
    createWindow: opened, createFramelessWindow: opened, createSidebarMaterialWindow: undefined,
    // An error reaches us only after the window it closed is gone.
    closeWindow: windowId => queueMicrotask(() => {
      session.receive({ type: "closing", windowId })
      session.receive({ type: "closed", windowId })
    }),
    finishWindowClose: ignore, setWindowVisibility: ignore, setWindowState: ignore, requestWindowFrame: ignore,
    setWindowCursor: ignore, openWindowURL: ignore, writeWindowClipboard: ignore, setWindowTextInput: ignore,
    setWindowAccessibility: undefined, announceWindowAccessibility: undefined, setWindowDragRegions: ignore,
    setWindowDarkMode: undefined, setWindowControlsPosition: undefined, setWindowControlsVisible: undefined,
    setWindowMenu: ignore, showFileDialog: ignore, setWindowOverlaySurface: undefined, showNotification: ignore,
  }
  // The functions of an addon are not enumerable, so a spread would lose them.
  const addon = Object.assign({}, ...Object.getOwnPropertyNames(native).map(name => ({ [name]: Reflect.get(native, name) })), replaced) as WindowAddon
  let presenter!: MetalPresenter
  const session = createApplication(addon, { name: "Sunglint Film" }, () => presenter = MetalPresenter.createOffscreen(),
    false, undefined, error => { failure ??= error })
  const mounting = session.mount(() => (
    <Application mainWindow="film">
      <Window id="film" title="Film" size={{ width, height }} themes={{ light: lightTheme, dark: darkTheme }}>{view()}</Window>
    </Application>
  ))
  session.receive({ type: "opened", windowId: window, width, height, scale, visible: true, dark: true, focused: true })
  await mounting
  session.finishSetup()

  const send = (event: WindowEvent) => session.receive({ ...event, windowId: window } as Parameters<typeof session.receive>[0])
  return {
    send,
    /** Move the clock and draw. A frame can ask for another, as when text or an image arrives. */
    async frame(now: number, passes = 2): Promise<void> {
      advanceTo(now)
      for (let pass = 0; pass < passes; pass++) {
        send({ type: "frame", now } as WindowEvent)
        await breathe()
        if (failure) throw failure
      }
    },
    pixels: () => presenter.readPixels(),
    /** Leaves without the farewells of an application that has windows to close. */
    close: () => process.exit(0),
  }
}
