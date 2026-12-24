/** @jsxImportSource @sunglint/ui */
import {
  Canvas, Col, Layers, Match, Rect, Row, Switch, createSignal, interact, rawColor,
  type Bounds, type Child, type PointerCursor, type PointerInputEvent, type ReadonlySignal, type SafeAreaInsets,
} from "@sunglint/ui"
import { SafeAreaContext } from "@sunglint/ui/host"
import { chromePalette } from "./chrome-colors"
import { drawMacTrafficGlyph } from "./icons"
import type { DesktopPlatform, SimulatorThemeMode } from "./types"

export type ResizeEdge = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se"

export interface FloatingWindowFrameProps {
  readonly id: string
  readonly title: string
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  readonly focused: () => boolean
  readonly maximized: () => boolean
  readonly controlsVisible?: () => boolean
  readonly titleBarHeight: number
  readonly safeArea: ReadonlySignal<SafeAreaInsets>
  readonly bounds: () => Bounds
  readonly content: Child
  readonly onFocus: () => void
  readonly onClose: () => void
  readonly onMinimize: () => void
  readonly onToggleMaximize: () => void
  readonly onDragStart: (canvasX: number, canvasY: number) => void
  readonly onDragMove: (canvasX: number, canvasY: number) => void
  readonly onDragEnd: () => void
  readonly onResizeStart: (edge: ResizeEdge, canvasX: number, canvasY: number) => void
  readonly onResizeMove: (edge: ResizeEdge, canvasX: number, canvasY: number) => void
  readonly onResizeEnd: () => void
}

const MAC_CLOSE = rawColor("#ff5f57")
const MAC_MIN = rawColor("#febc2e")
const MAC_MAX = rawColor("#28c840")
const WIN_CLOSE_HOVER = rawColor("#c42b1c")
const LINUX_CLOSE_HOVER = rawColor("#e95420")

function ResizeHandle(props: {
  readonly edge: ResizeEdge
  readonly cursor: PointerCursor
  readonly width?: number | "100%"
  readonly height?: number | "100%"
  readonly onFocus: () => void
  readonly onStart: (edge: ResizeEdge, x: number, y: number) => void
  readonly onMove: (edge: ResizeEdge, x: number, y: number) => void
  readonly onEnd: () => void
}): Child {
  return (
    <Rect
      width={props.width}
      height={props.height}
      cursor={props.cursor}
      accessibility={false}
      interact={interact(target => target.on("pointerdown", down => {
        if (down.button !== 0) return
        down.preventDefault()
        props.onFocus()
        props.onStart(props.edge, down.canvasPosition.x, down.canvasPosition.y)
        const offMove = target.on("pointermove", mv => {
          props.onMove(props.edge, mv.canvasPosition.x, mv.canvasPosition.y)
        })
        const finish = () => {
          offMove()
          offUp()
          offCancel()
          props.onEnd()
        }
        const offUp = target.on("pointerup", finish)
        const offCancel = target.on("pointercancel", finish)
      }))}
    />
  )
}

export function FloatingWindowFrame(props: FloatingWindowFrameProps): Child {
  const [controlsHovered, setControlsHovered] = createSignal(false)
  const [winCloseHovered, setWinCloseHovered] = createSignal(false)
  const [linuxCloseHovered, setLinuxCloseHovered] = createSignal(false)

  let dragging = false
  let lastTitleClickAt = 0

  const pal = () => chromePalette(props.platform(), props.themeMode())
  const showWindowControls = () => (props.controlsVisible ? props.controlsVisible() : true) || controlsHovered()
  const radius = () => {
    if (props.maximized()) return 0
    const os = props.platform()
    return os === "windows" ? 8 : os === "linux" ? 12 : 11
  }

  function handleWindowPointer(event: PointerInputEvent): void {
    if (event.type === "down") {
      props.onFocus()
      // Empty space inside the reserved title-bar band drags the window (interactive children handle their own clicks)
      if (event.position.y <= props.titleBarHeight) {
        const now = performance.now()
        if (now - lastTitleClickAt < 320) {
          lastTitleClickAt = 0
          props.onToggleMaximize()
          return
        }
        lastTitleClickAt = now
        dragging = true
        props.onDragStart(event.canvasPosition.x, event.canvasPosition.y)
      }
      return
    }
    if (event.type === "move" && dragging) {
      props.onDragMove(event.canvasPosition.x, event.canvasPosition.y)
      return
    }
    if ((event.type === "up" || event.type === "cancel") && dragging) {
      dragging = false
      props.onDragEnd()
    }
  }

  return (
    <Layers
      width="100%"
      height="100%"
      alignment="topStart"
      layoutData={props.bounds()}
      cursor="default"
      onClick={() => props.onFocus()}
      interact={interact(target => target.on("pointerdown", down => {
        handleWindowPointer(down)
        if (!dragging) return
        const offMove = target.on("pointermove", mv => handleWindowPointer(mv))
        const finish = (ev: PointerInputEvent) => { offMove(); offUp(); offCancel(); handleWindowPointer(ev) }
        const offUp = target.on("pointerup", finish)
        const offCancel = target.on("pointercancel", finish)
      }, { buttons: [0, 1, 3, 4] }))}
      style={{
        fill: pal().windowFill,
        radius: radius(),
        border: {
          width: 0.75,
          color: props.focused() ? pal().windowBorderActive : pal().windowBorderInactive,
        },
        shadow: props.focused()
          ? [
              { color: pal().shadowActive, offsetY: 20, blur: 48, spread: -10 },
              { inset: true, color: pal().windowSpecular, offsetY: 0.75, blur: 0 },
            ]
          : [{ color: pal().shadowInactive, offsetY: 12, blur: 28, spread: -10 }],
      }}
    >
      {/* Clipped Application Scene inside its own SafeAreaContext */}
      <Col
        width="100%"
        height="100%"
        align="stretch"
        clip
        style={{ radius: radius() }}
      >
        <SafeAreaContext.Provider value={props.safeArea}>
          {props.content}
        </SafeAreaContext.Provider>
      </Col>

      {/* Native OS Window Controls Overlay (aligned inside exact SafeArea) */}
      <Row
        width="100%"
        height={props.titleBarHeight}
        opacity={showWindowControls() ? 1 : 0}
        transition={{ opacity: { durationMs: 200, easing: "ease-out" } }}
        pointerEvents={showWindowControls() ? "box-none" : "none"}
      >
        <Switch>
          {/* macOS Traffic Lights (left SafeArea: 74px) */}
          <Match when={props.platform() === "macos"}>
            <Row
              height={props.titleBarHeight}
              padding={{ left: 16 }}
              gap={8}
              align="center"
              onPointerEnter={() => setControlsHovered(true)}
              onPointerLeave={() => setControlsHovered(false)}
            >
            {(["close", "minimize", "maximize"] as const).map(kind => {
              const activeFill = kind === "close" ? MAC_CLOSE : kind === "minimize" ? MAC_MIN : MAC_MAX
              const label = kind === "close" ? "Close window" : kind === "minimize" ? "Minimize window" : "Zoom window"
              const onAct = () => {
                if (kind === "close") props.onClose()
                else if (kind === "minimize") props.onMinimize()
                else props.onToggleMaximize()
              }
              return (
                <Canvas
                  width={12}
                  height={12}
                  cursor="pointer"
                  accessibility={{ role: "button", label, onPress: onAct }}
                  onClick={event => {
                    event.stopPropagation()
                    onAct()
                  }}
                  draw={canvas => {
                    const colored = props.focused() || controlsHovered()
                    canvas.fillCircle(6, 6, 6, colored ? activeFill : pal().macDotInactive)
                    canvas.strokeCircle(6, 6, 5.75, rawColor("#0000002e"), 0.5)
                    if (controlsHovered()) {
                      drawMacTrafficGlyph(canvas, kind, 6, 6)
                    }
                  }}
                />
              )
            })}
          </Row>
        </Match>

        {/* Windows 11 Caption Buttons (right SafeArea: 138px) */}
        <Match when={props.platform() === "windows"}>
          <Row width="100%" height={props.titleBarHeight} justify="end" align="center" pointerEvents="box-none">
            <Row height={props.titleBarHeight} align="center" pointerEvents="auto">
              {/* Minimize */}
              <Row
                width={46}
                height={props.titleBarHeight}
                align="center"
                justify="center"
                cursor="pointer"
                style={{ fill: "transparent", hover: { fill: pal().hoverFill } }}
                accessibility={{ role: "button", label: "Minimize", onPress: props.onMinimize }}
                onClick={event => { event.stopPropagation(); props.onMinimize() }}
              >
                <Canvas
                  width={10}
                  height={10}
                  accessibility={false}
                  draw={canvas => canvas.drawLine(1, 5, 9, 5, pal().barFg, 1.1)}
                />
              </Row>

              {/* Maximize / Restore */}
              <Row
                width={46}
                height={props.titleBarHeight}
                align="center"
                justify="center"
                cursor="pointer"
                style={{ fill: "transparent", hover: { fill: pal().hoverFill } }}
                accessibility={{ role: "button", label: props.maximized() ? "Restore" : "Maximize", onPress: props.onToggleMaximize }}
                onClick={event => { event.stopPropagation(); props.onToggleMaximize() }}
              >
                <Canvas
                  width={10}
                  height={10}
                  accessibility={false}
                  draw={canvas => {
                    if (props.maximized()) {
                      canvas.strokeRect(1.5, 3, 5.5, 5.5, pal().barFg, 1.0)
                      canvas.drawPolyline([[3, 3], [3, 1.5], [8.5, 1.5], [8.5, 7], [7, 7]], pal().barFg, 1.0)
                    } else {
                      canvas.strokeRect(1.5, 1.5, 7, 7, pal().barFg, 1.0)
                    }
                  }}
                />
              </Row>

              {/* Close */}
              <Row
                width={46}
                height={props.titleBarHeight}
                align="center"
                justify="center"
                cursor="pointer"
                onPointerEnter={() => setWinCloseHovered(true)}
                onPointerLeave={() => setWinCloseHovered(false)}
                style={{
                  fill: winCloseHovered() ? WIN_CLOSE_HOVER : "transparent",
                  radius: props.maximized() ? 0 : { topRight: 8 },
                }}
                accessibility={{ role: "button", label: "Close", onPress: props.onClose }}
                onClick={event => { event.stopPropagation(); props.onClose() }}
              >
                <Canvas
                  width={10}
                  height={10}
                  accessibility={false}
                  draw={canvas => {
                    const color = winCloseHovered() ? rawColor("#ffffff") : pal().barFg
                    canvas.drawLine(1.5, 1.5, 8.5, 8.5, color, 1.15)
                    canvas.drawLine(8.5, 1.5, 1.5, 8.5, color, 1.15)
                  }}
                />
              </Row>
            </Row>
          </Row>
        </Match>

        {/* Linux GNOME Circular CSD Buttons (right SafeArea: 108px) */}
        <Match when={props.platform() === "linux"}>
          <Row width="100%" height={props.titleBarHeight} justify="end" align="center" padding={{ right: 10 }} pointerEvents="box-none">
            <Row gap={6} align="center" pointerEvents="auto">
              <Row
                width={24}
                height={24}
                align="center"
                justify="center"
                cursor="pointer"
                style={{ fill: pal().linuxBtnFill, radius: 12, hover: { fill: pal().linuxBtnHover } }}
                accessibility={{ role: "button", label: "Minimize", onPress: props.onMinimize }}
                onClick={event => { event.stopPropagation(); props.onMinimize() }}
              >
                <Canvas
                  width={10}
                  height={10}
                  accessibility={false}
                  draw={canvas => canvas.drawLine(2, 6.5, 8, 6.5, pal().panelFg, 1.3, "round")}
                />
              </Row>

              <Row
                width={24}
                height={24}
                align="center"
                justify="center"
                cursor="pointer"
                style={{ fill: pal().linuxBtnFill, radius: 12, hover: { fill: pal().linuxBtnHover } }}
                accessibility={{ role: "button", label: props.maximized() ? "Unmaximize" : "Maximize", onPress: props.onToggleMaximize }}
                onClick={event => { event.stopPropagation(); props.onToggleMaximize() }}
              >
                <Canvas
                  width={10}
                  height={10}
                  accessibility={false}
                  draw={canvas => canvas.strokeRect(2, 2, 6, 6, pal().panelFg, 1.25, 1)}
                />
              </Row>

              <Row
                width={24}
                height={24}
                align="center"
                justify="center"
                cursor="pointer"
                onPointerEnter={() => setLinuxCloseHovered(true)}
                onPointerLeave={() => setLinuxCloseHovered(false)}
                style={{ fill: linuxCloseHovered() ? LINUX_CLOSE_HOVER : pal().linuxBtnFill, radius: 12 }}
                accessibility={{ role: "button", label: "Close", onPress: props.onClose }}
                onClick={event => { event.stopPropagation(); props.onClose() }}
              >
                <Canvas
                  width={10}
                  height={10}
                  accessibility={false}
                  draw={canvas => {
                    const c = linuxCloseHovered() ? rawColor("#ffffff") : pal().panelFg
                    canvas.drawLine(2.4, 2.4, 7.6, 7.6, c, 1.3, "round")
                    canvas.drawLine(7.6, 2.4, 2.4, 7.6, c, 1.3, "round")
                  }}
                />
              </Row>
            </Row>
          </Row>
        </Match>
      </Switch>
      </Row>

      {/* 8-Edge & Corner Resize Handles (active when not maximized) */}
      {!props.maximized() ? (
        <Col width="100%" height="100%" pointerEvents="box-none">
          {/* Top edge: nw, n, ne */}
          <Row width="100%" height={6} pointerEvents="box-none">
            <ResizeHandle edge="nw" cursor="nwse-resize" width={10} height={6} onFocus={props.onFocus} onStart={props.onResizeStart} onMove={props.onResizeMove} onEnd={props.onResizeEnd} />
            <Row grow={1} height={6} pointerEvents="auto">
              <ResizeHandle edge="n" cursor="ns-resize" width="100%" height={6} onFocus={props.onFocus} onStart={props.onResizeStart} onMove={props.onResizeMove} onEnd={props.onResizeEnd} />
            </Row>
            <ResizeHandle edge="ne" cursor="nesw-resize" width={10} height={6} onFocus={props.onFocus} onStart={props.onResizeStart} onMove={props.onResizeMove} onEnd={props.onResizeEnd} />
          </Row>
          {/* Middle row: w, spacer, e */}
          <Row width="100%" grow={1} pointerEvents="box-none">
            <Row width={5} height="100%" pointerEvents="auto">
              <ResizeHandle edge="w" cursor="ew-resize" width={5} height="100%" onFocus={props.onFocus} onStart={props.onResizeStart} onMove={props.onResizeMove} onEnd={props.onResizeEnd} />
            </Row>
            <Rect grow={1} height="100%" pointerEvents="none" accessibility={false} />
            <Row width={5} height="100%" pointerEvents="auto">
              <ResizeHandle edge="e" cursor="ew-resize" width={5} height="100%" onFocus={props.onFocus} onStart={props.onResizeStart} onMove={props.onResizeMove} onEnd={props.onResizeEnd} />
            </Row>
          </Row>
          {/* Bottom edge: sw, s, se */}
          <Row width="100%" height={6} pointerEvents="box-none">
            <ResizeHandle edge="sw" cursor="nesw-resize" width={10} height={6} onFocus={props.onFocus} onStart={props.onResizeStart} onMove={props.onResizeMove} onEnd={props.onResizeEnd} />
            <Row grow={1} height={6} pointerEvents="auto">
              <ResizeHandle edge="s" cursor="ns-resize" width="100%" height={6} onFocus={props.onFocus} onStart={props.onResizeStart} onMove={props.onResizeMove} onEnd={props.onResizeEnd} />
            </Row>
            <ResizeHandle edge="se" cursor="nwse-resize" width={10} height={6} onFocus={props.onFocus} onStart={props.onResizeStart} onMove={props.onResizeMove} onEnd={props.onResizeEnd} />
          </Row>
        </Col>
      ) : null}
    </Layers>
  )
}
