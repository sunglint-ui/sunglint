/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Text, TitleBar, createSignal, signal, type Bounds, type Size } from "@sunglint/ui"
import { render } from "@sunglint/testing"
import {
  DesktopSimulatorView,
  type DesktopPlatform,
  type SimulatedAppDescriptor,
  type SimulatedAppHost,
  type SimulatedTrayAppDescriptor,
  type SimulatorThemeMode,
} from "../../src/desktop-simulator"
import type { ActiveToast } from "../../src/desktop-simulator/overlays"
import {
  SimulatorOverlayScene,
  computeOverlayLayerState,
  type PopoverState,
} from "../../src/desktop-simulator/simulator"
import { DesktopWallpaper } from "../../src/desktop-simulator/wallpaper"

function makeStubApp(id: string, name: string, withTray = false): SimulatedAppDescriptor {
  return {
    id,
    name,
    iconSvg: "",
    defaultSize: { width: 680, height: 420 },
    minSize: { width: 420, height: 300 },
    titleBarHeight: 44,
    render(host) {
      host.setMenus([
        {
          label: "File",
          items: [{ label: `Action in ${name}`, onSelect: () => host.notify({ title: name, body: "Menu ran" }) }],
        },
      ])
      if (withTray) {
        host.setTray({
          tooltip: `${name} Tray`,
          items: [{ label: `Ping ${name}`, onSelect: () => host.focusWindow() }],
        })
      }
      return (
        <Col grow={1} width="100%" align="stretch" style={{ fill: "surface" }}>
          <TitleBar
            height={44}
            leading={<Text text={`${name} Window`} />}
          />
          <Row grow={1} align="center" justify="center">
            <Text text={`${name} Body`} />
          </Row>
        </Col>
      )
    },
  }
}

function makeStubTrayApp(): SimulatedTrayAppDescriptor {
  return {
    id: "sysmon",
    name: "System Monitor",
    iconSvg: "",
    popoverSize: { width: 320, height: 360 },
    subscribeBadge(onChange) {
      onChange("31%")
      return () => {}
    },
    render() {
      const [tab, setTab] = createSignal<"all" | "cpu">("all")
      return (
        <Col grow={1} width="100%" padding={12} gap={8} style={{ fill: "surface" }}>
          <Text text="System Monitor Popover" />
          <Row gap={6}>
            <Row
              padding={6}
              accessibility={() => ({ role: "tab", label: "All", selected: tab() === "all", onPress: () => setTab("all") })}
              onClick={() => setTab("all")}
            >
              <Text text="All" accessibility={false} />
            </Row>
            <Row
              padding={6}
              accessibility={() => ({ role: "tab", label: "CPU", selected: tab() === "cpu", onPress: () => setTab("cpu") })}
              onClick={() => setTab("cpu")}
            >
              <Text text="CPU" accessibility={false} />
            </Row>
          </Row>
          <Text text={tab() === "cpu" ? "CPU Detail Panel" : "All Subsystems Panel"} />
        </Col>
      )
    },
  }
}

describe("Sunglint-rendered DesktopSimulatorView", () => {
  test("opens default app, opens tray popover without click-inside dismissal, and handles per-app on-demand trays", () => {
    const platform = signal<DesktopPlatform>("macos")
    const view = render(
      () => (
        <DesktopSimulatorView
          platform={platform}
          apps={[makeStubApp("markdown", "Markdown Studio", false), makeStubApp("chart", "Time Series", true)]}
          trayApps={[makeStubTrayApp()]}
          initialOpenApps={["markdown"]}
        />
      ),
      { size: { width: 1120, height: 680 } },
    )
    try {
      // Only Markdown Studio opens initially; Time Series tray is NOT registered yet
      expect(view.snapshot().some(n => n.label === "Markdown Studio Body")).toBe(true)
      expect(view.snapshot().some(n => n.label === "Time Series Body")).toBe(false)
      expect(view.queryByRole("button", { name: "Time Series Tray" })).toBeNull()

      // Verify authentic layer geometry (TopBar at top, Dock at bottom, Window centered in work area)
      const appleBounds = view.getByRole("button", { name: "Apple menu" }).bounds
      const dockChartBounds = view.getByRole("button", { name: "Time Series" }).bounds
      expect(appleBounds.y).toBeLessThan(28)
      expect(dockChartBounds.y).toBeGreaterThan(580)

      // Open System Monitor tray popover & click CPU tab inside it — must remain open!
      expect(view.click(view.getByRole("button", { name: "System Monitor" }))).toBe(true)
      expect(view.snapshot().some(n => n.label === "All Subsystems Panel")).toBe(true)
      expect(view.click(view.getByRole("tab", { name: "CPU" }))).toBe(true)
      expect(view.snapshot().some(n => n.label === "CPU Detail Panel")).toBe(true)

      // Launch Time Series from the Dock -> registers its own per-app tray icon!
      expect(view.click(view.getByRole("button", { name: "Time Series" }))).toBe(true)
      expect(view.snapshot().some(n => n.label === "Time Series Body")).toBe(true)
      expect(view.getByRole("button", { name: "Time Series Tray" })).toBeDefined()

      // Close focused Time Series window -> automatically unregisters its on-demand tray icon!
      const closeButtons = view.queryAllByRole("button", { name: "Close window" })
      expect(closeButtons.length).toBe(2)
      expect(view.click(closeButtons[closeButtons.length - 1])).toBe(true)
      expect(view.queryByRole("button", { name: "Time Series Tray" })).toBeNull()

      // Switch OS to Windows -> macOS Apple menu disappears, Windows Start appears
      platform.set("windows")
      view.advanceTime(16)
      expect(view.queryByRole("button", { name: "Apple menu" })).toBeNull()
      expect(view.getByRole("button", { name: "Windows Start" })).toBeDefined()

      // Switch OS to Linux -> GNOME Activities appears
      platform.set("linux")
      view.advanceTime(16)
      expect(view.getByRole("button", { name: "Activities" })).toBeDefined()
    } finally {
      view.unmount()
    }
  })

  test("DesktopWallpaper renders full non-zero frame when mounted as standalone root across all platforms", () => {
    const platform = signal<DesktopPlatform>("macos")
    let drawCalls = 0
    const view = render(
      () => (
        <DesktopWallpaper
          platform={() => {
            drawCalls++
            return platform.get()
          }}
          themeMode={() => "dark"}
        />
      ),
      { size: { width: 1120, height: 680 } },
    )
    try {
      expect(drawCalls).toBeGreaterThan(0)
      const afterMac = drawCalls
      platform.set("windows")
      view.advanceTime(16)
      expect(drawCalls).toBeGreaterThan(afterMac)
      const afterWin = drawCalls
      platform.set("linux")
      view.advanceTime(16)
      expect(drawCalls).toBeGreaterThan(afterWin)
    } finally {
      view.unmount()
    }
  })

  test("computeOverlayLayerState clips popovers below OS chrome bars and keeps desktop interactive before/during toasts", () => {
    const stageSize: Size = { width: 1120, height: 680 }

    // Idle overlay is hidden and non-interactive
    expect(computeOverlayLayerState({
      hasPopover: false,
      hasToasts: false,
      platform: "macos",
      stageSize,
    })).toEqual({ hidden: true, pointerEvents: "none", clipPath: "" })

    // Popover clips out TopBar on macOS/Linux and Taskbar on Windows so chrome remains interactive
    expect(computeOverlayLayerState({
      hasPopover: true,
      hasToasts: false,
      platform: "macos",
      stageSize,
    })).toEqual({ hidden: false, pointerEvents: "auto", clipPath: "inset(28px 0px 0px 0px)" })
    expect(computeOverlayLayerState({
      hasPopover: true,
      hasToasts: false,
      platform: "linux",
      stageSize,
    })).toEqual({ hidden: false, pointerEvents: "auto", clipPath: "inset(30px 0px 0px 0px)" })
    expect(computeOverlayLayerState({
      hasPopover: true,
      hasToasts: false,
      platform: "windows",
      stageSize,
    })).toEqual({ hidden: false, pointerEvents: "auto", clipPath: "inset(0px 0px 46px 0px)" })

    // First toast before layout publishes bounds must NOT capture pointer events across the full stage
    expect(computeOverlayLayerState({
      hasPopover: false,
      hasToasts: true,
      platform: "macos",
      stageSize,
      toastBounds: undefined,
    })).toEqual({ hidden: false, pointerEvents: "none", clipPath: "" })

    // Once toast bounds are measured, clipPath restricts interaction to the toast region (+ shadow pad)
    expect(computeOverlayLayerState({
      hasPopover: false,
      hasToasts: true,
      platform: "macos",
      stageSize,
      toastBounds: { x: 784, y: 38, width: 324, height: 80 },
    })).toEqual({
      hidden: false,
      pointerEvents: "auto",
      clipPath: "inset(28px 0px 538px 768px)",
    })
  })

  test("SimulatorOverlayScene reactively updates menu switching, tray switching/resize, and toast bounds across OS changes", () => {
    const platform = signal<DesktopPlatform>("macos")
    const stageSize = signal<Size>({ width: 1120, height: 680 })
    const popover = signal<PopoverState | undefined>({
      kind: "menu",
      key: "menu:File",
      anchorX: 120,
      alignRight: false,
      above: false,
      headerTitle: "File Actions",
      items: [{ label: "New Document", shortcut: "⌘N" }],
    })
    const toasts = signal<readonly ActiveToast[]>([])
    const publishedToastBounds: (Bounds | undefined)[] = []
    let dismissed = 0

    const trayA: SimulatedTrayAppDescriptor = {
      id: "tray-a",
      name: "Tray Alpha",
      iconSvg: "",
      popoverSize: { width: 320, height: 300 },
      render: () => <Col grow={1} width="100%"><Text text="Alpha Content" /></Col>,
    }
    const trayB: SimulatedTrayAppDescriptor = {
      id: "tray-b",
      name: "Tray Beta",
      iconSvg: "",
      popoverSize: { width: 360, height: 340 },
      render: () => <Col grow={1} width="100%"><Text text="Beta Content" /></Col>,
    }

    const view = render(
      () => (
        <SimulatorOverlayScene
          stageSize={() => stageSize.get()}
          platform={() => platform.get()}
          themeMode={() => "dark"}
          fullscreen={() => false}
          popover={() => popover.get()}
          toasts={() => toasts.get()}
          trayApps={[trayA, trayB]}
          renderTrayContent={tray => tray.render({
            platform,
            themeMode: signal("dark"),
            setStatusText() {},
            notify() {},
            closePopover() { dismissed++ },
          })}
          onDismissPopover={() => { dismissed++ }}
          onSelectPlatform={next => platform.set(next)}
          onToggleTheme={() => {}}
          onToggleFullscreen={() => {}}
          onSendTestNotification={() => {}}
          onPressToast={() => {}}
          onToastBoundsChange={bounds => publishedToastBounds.push(bounds)}
        />
      ),
      { size: { width: 1120, height: 680 } },
    )
    try {
      // Initial menu renders
      expect(view.getByRole("menuitem", { name: "New Document" })).toBeDefined()

      // Switch directly to another menu (kind stays "menu") -> must update items & header reactively
      popover.set({
        kind: "menu",
        key: "menu:Window",
        anchorX: 240,
        alignRight: false,
        above: false,
        headerTitle: "Window Commands",
        items: [{ label: "Tile Window to Left of Screen", shortcut: "⌃⌘←" }],
      })
      view.flush()
      expect(view.queryByRole("menuitem", { name: "New Document" })).toBeNull()
      const tileItem = view.getByRole("menuitem", { name: "Tile Window to Left of Screen" })
      expect(tileItem.bounds.x).toBeGreaterThanOrEqual(240)

      // Open Tray A, then switch directly to Tray B -> must swap mounted tray content
      popover.set({ kind: "tray-app", key: "tray-app:tray-a", trayId: "tray-a", anchorX: 1080, above: false })
      view.flush()
      expect(view.snapshot().some(n => n.label === "Alpha Content")).toBe(true)

      popover.set({ kind: "tray-app", key: "tray-app:tray-b", trayId: "tray-b", anchorX: 1080, above: false })
      view.flush()
      expect(view.snapshot().some(n => n.label === "Alpha Content")).toBe(false)
      expect(view.snapshot().some(n => n.label === "Beta Content")).toBe(true)

      // Resizing stage while tray-app is open must clamp tray popover width reactively
      stageSize.set({ width: 300, height: 400 })
      view.flush()
      const betaText = view.snapshot().find(n => n.label === "Beta Content")!
      expect(betaText.bounds.x + betaText.bounds.width).toBeLessThanOrEqual(300)

      // Restore stage size, close popover, and push a toast -> must publish toast bounds and reposition on OS change
      stageSize.set({ width: 1120, height: 680 })
      popover.set(undefined)
      toasts.set([{
        id: 1,
        appName: "Sunglint",
        notification: { title: "Build Complete", body: "Ready to ship" },
      }])
      view.flush()
      const macBounds = publishedToastBounds.at(-1)
      expect(macBounds).toBeDefined()
      expect(macBounds!.y).toBe(38)
      expect(macBounds!.x).toBeGreaterThan(700)

      // Add 2nd toast -> published toast height must grow
      toasts.set([
        ...toasts.get(),
        { id: 2, appName: "Sunglint", notification: { title: "Second Toast", body: "More details" } },
      ])
      view.flush()
      const twoToastBounds = publishedToastBounds.at(-1)
      expect(twoToastBounds).toBeDefined()
      expect(twoToastBounds!.height).toBeGreaterThan(macBounds!.height)

      // Switch OS to Windows -> toast must move to bottom-right and republish bounds
      platform.set("windows")
      view.flush()
      const winBounds = publishedToastBounds.at(-1)
      expect(winBounds).toBeDefined()
      expect(winBounds!.y).toBeGreaterThan(300)

      // Switch OS to Linux -> toast must center horizontally at top
      platform.set("linux")
      view.flush()
      const linuxBounds = publishedToastBounds.at(-1)
      expect(linuxBounds).toBeDefined()
      expect(linuxBounds!.y).toBe(38)
      expect(linuxBounds!.x).toBeLessThan(500)
      expect(dismissed).toBe(0)
    } finally {
      view.unmount()
    }
  })

  test("app render(host) runs once untracked even when calling host.setMenus and reading host signals synchronously", () => {
    const platform = signal<DesktopPlatform>("macos")
    const themeMode = signal<SimulatorThemeMode>("dark")
    let renderCalls = 0
    const view = render(
      () => (
        <DesktopSimulatorView
          platform={platform}
          themeMode={themeMode}
          apps={[
            {
              id: "sync-menus",
              name: "Sync Menus App",
              iconSvg: "<svg/>",
              defaultSize: { width: 640, height: 420 },
              render(host) {
                renderCalls++
                // Synchronously read a reactive host signal and write menus during setup.
                const os = host.platform.get()
                host.setMenus([{ label: "File", items: [{ label: `Open (${os})` }] }])
                return <Col grow={1}><Text text="Sync Menus Body" /></Col>
              },
            },
          ]}
          initialOpenApps={["sync-menus"]}
        />
      ),
      { size: { width: 1120, height: 680 } },
    )
    try {
      expect(renderCalls).toBe(1)
      expect(view.snapshot().some(n => n.label === "Sync Menus Body")).toBe(true)
      platform.set("windows")
      view.advanceTime(16)
      expect(renderCalls).toBe(1)
    } finally {
      view.unmount()
    }
  })

  test("host.setWindowControlsVisible hides and restores frameless window controls cleanly", () => {
    const platform = signal<DesktopPlatform>("macos")
    const themeMode = signal<SimulatorThemeMode>("light")
    let toggleControls!: (visible: boolean) => void
    let stageClicks = 0

    const view = render(
      () => (
        <DesktopSimulatorView
          platform={platform}
          themeMode={themeMode}
          apps={[
            {
              id: "auto-hide-chrome",
              name: "Auto Hide Chrome",
              iconSvg: "<svg/>",
              defaultSize: { width: 640, height: 420 },
              render(host) {
                toggleControls = visible => host.setWindowControlsVisible(visible)
                return (
                  <Col grow={1} width="100%" onClick={() => { stageClicks++ }}>
                    <Text text="Auto Hide Body" />
                  </Col>
                )
              },
            },
          ]}
          initialOpenApps={["auto-hide-chrome"]}
        />
      ),
      { size: { width: 1120, height: 680 } },
    )
    try {
      const closeBtn = view.getByRole("button", { name: "Close window" })
      const closeCenter = {
        x: closeBtn.bounds.x + closeBtn.bounds.width / 2,
        y: closeBtn.bounds.y + closeBtn.bounds.height / 2,
      }

      // Hide window controls: clicking where the close dot was must pass through without closing the window.
      toggleControls(false)
      view.advanceTime(250)
      view.click(closeCenter)
      view.advanceTime(16)
      expect(view.snapshot().some(n => n.label === "Auto Hide Body")).toBe(true)
      expect(stageClicks).toBe(1)

      // Restore window controls: clicking the close dot closes the window normally.
      toggleControls(true)
      view.advanceTime(250)
      view.click(closeCenter)
      view.advanceTime(16)
      expect(view.snapshot().some(n => n.label === "Auto Hide Body")).toBe(false)
    } finally {
      view.unmount()
    }
  })

  test("macOS closeBehavior='hide' preserves window state across close and Dock reopen, and exposes reactive window signals", () => {
    const platform = signal<DesktopPlatform>("macos")
    const themeMode = signal<SimulatorThemeMode>("dark")
    let renderCount = 0
    let appHost: SimulatedAppHost | undefined
    const view = render(
      () => (
        <DesktopSimulatorView
          platform={platform}
          themeMode={themeMode}
          apps={[
            {
              id: "hide-app",
              name: "Hide App",
              iconSvg: "<svg/>",
              defaultSize: { width: 640, height: 420 },
              closeBehavior: "hide",
              render(host) {
                renderCount++
                appHost = host
                return (
                  <Col grow={1} width="100%">
                    <Text text="Hideable Body" />
                  </Col>
                )
              },
            },
          ]}
          initialOpenApps={["hide-app"]}
        />
      ),
      { size: { width: 1120, height: 680 } },
    )
    try {
      expect(renderCount).toBe(1)
      expect(appHost!.focused.get()).toBe(true)
      expect(appHost!.visible.get()).toBe(true)
      expect(appHost!.minimized.get()).toBe(false)
      expect(appHost!.maximized.get()).toBe(false)

      // Minimize & maximize update reactive signals
      appHost!.toggleMaximizeWindow()
      expect(appHost!.maximized.get()).toBe(true)
      appHost!.minimizeWindow()
      expect(appHost!.minimized.get()).toBe(true)
      expect(appHost!.visible.get()).toBe(false)
      expect(appHost!.focused.get()).toBe(false)

      // Restore & close with closeBehavior: "hide" -> hidden, scene preserved
      appHost!.focusWindow()
      expect(appHost!.visible.get()).toBe(true)
      appHost!.closeWindow()
      view.advanceTime(16)
      expect(appHost!.visible.get()).toBe(false)
      expect(view.snapshot().some(n => n.label === "Hideable Body")).toBe(false)

      // Reopen via Dock button -> restores without re-running render()
      view.click(view.getByRole("button", { name: "Hide App" }))
      view.advanceTime(16)
      expect(renderCount).toBe(1)
      expect(appHost!.visible.get()).toBe(true)
      expect(appHost!.focused.get()).toBe(true)
      expect(view.snapshot().some(n => n.label === "Hideable Body")).toBe(true)

      // Explicit quitApp() destroys window and next Dock open mounts fresh
      appHost!.quitApp()
      view.advanceTime(16)
      view.click(view.getByRole("button", { name: "Hide App" }))
      view.advanceTime(16)
      expect(renderCount).toBe(2)
    } finally {
      view.unmount()
    }
  })
})
