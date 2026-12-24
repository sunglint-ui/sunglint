/** @jsxImportSource @sunglint/ui */
import {
  Canvas, Col, For, Layers, Rect, Row, Show, Spacer, Text, createSignal, interact, rawColor, spring, untracked,
  type AccessibilityProps, type Bounds, type CanvasContext, type Child,
  type PaintColor, type PointerInputEvent, type Size,
} from "@sunglint/ui"
import { chromePalette, formatOsClock } from "./chrome-colors"
import {
  drawAppIcon, drawDefaultTrayGlyph, drawMacTrashIcon, drawWifiGlyph, drawWindowsStartGlyph,
} from "./icons"
import type { DesktopPlatform, SimulatedAppDescriptor, SimulatedAppTray, SimulatorThemeMode } from "./types"

export interface DockWindowState {
  readonly app: SimulatedAppDescriptor
  readonly running: boolean
  readonly active: boolean
  readonly minimized: boolean
}

export interface TrayButtonSummary {
  readonly key: string
  readonly id: string
  readonly label: string
  readonly badge: string
  readonly open: boolean
  readonly drawIcon?: (canvas: CanvasContext, size: Readonly<Size>, color: PaintColor) => void
  readonly iconSvg?: string
  readonly onPress: (anchorX: number) => void
}

export interface DesktopDockProps {
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  readonly stageWidth: () => number
  readonly items: () => readonly DockWindowState[]
  readonly trayButtons: () => readonly TrayButtonSummary[]
  readonly controlCenterOpen: () => boolean
  readonly clockTick: () => number
  readonly onAppPress: (appId: string) => void
  readonly onTrashPress: () => void
  readonly onWindowsStartPress: (anchorX: number) => void
  readonly onControlCenterPress: (anchorX: number) => void
  readonly onShelfWidthChange?: (width: number) => void
}

const MAC_BASE_ICON = 40
const MAC_ICON_GAP = 8
const MAC_MAX_SCALE = 1.44
const MAC_GAUSS_SIGMA = 68
const MAC_DOCK_CANVAS_H = 92
const MAC_SHELF_H = 54
const MAC_SHELF_BOTTOM = 6
const TOOLTIP_FONT = "500 11.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
const CLOCK_FONT = "500 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"

interface MacSlot {
  readonly id: string
  readonly kind: "app" | "sep" | "trash"
  readonly label: string
  readonly running: boolean
  readonly app?: SimulatedAppDescriptor
}

interface ComputedSlot {
  readonly slot: MacSlot
  readonly x: number
  readonly y: number
  readonly size: number
  readonly centerX: number
}

function MacLinuxDock(props: DesktopDockProps): Child {
  const [hoverX, setHoverX] = createSignal<number | undefined>(undefined)
  const [bounceAt, setBounceAt] = createSignal<Readonly<Record<string, number>>>({})

  let lastSlots: ComputedSlot[] = []
  let shelfWidthSignal = createSignal(240)
  const [shelfWidth, setShelfWidth] = shelfWidthSignal

  const slots = (): MacSlot[] => {
    const os = props.platform()
    const list: MacSlot[] = props.items().map(item => ({
      id: item.app.id,
      kind: "app",
      label: item.app.name,
      running: item.running,
      app: item.app,
    }))
    if (os === "macos") {
      list.push({ id: "__sep__", kind: "sep", label: "", running: false })
      list.push({ id: "__trash__", kind: "trash", label: "Trash", running: false })
    }
    return list
  }

  const canvasWidth = () => {
    const count = props.items().length + (props.platform() === "macos" ? 1 : 0)
    return Math.min(Math.max(260, count * 68 + 90), Math.max(260, props.stageWidth() - 24))
  }

  function hitSlot(x: number, y: number): ComputedSlot | undefined {
    const shelfTop = MAC_DOCK_CANVAS_H - MAC_SHELF_BOTTOM - MAC_SHELF_H
    if (y < shelfTop - 26 || y > MAC_DOCK_CANVAS_H) return undefined
    for (const item of lastSlots) {
      if (item.slot.kind === "sep") continue
      if (x >= item.x - 4 && x <= item.x + item.size + 4 && y >= item.y - 6 && y <= item.y + item.size + 10) {
        return item
      }
    }
    return undefined
  }

  function triggerBounce(id: string): void {
    setBounceAt(prev => ({ ...prev, [id]: performance.now() }))
  }

  function handlePointer(event: PointerInputEvent): void {
    if (event.type === "up" && event.inside) {
      const hit = hitSlot(event.position.x, event.position.y)
      if (!hit) return
      if (hit.slot.kind === "trash") {
        props.onTrashPress()
      } else if (hit.slot.app) {
        triggerBounce(hit.slot.id)
        props.onAppPress(hit.slot.app.id)
      }
    }
  }

  const pal = () => chromePalette(props.platform(), props.themeMode())
  const isMac = () => props.platform() === "macos"

  return (
    <Row width="100%" justify="center" align="end" pointerEvents="box-none">
      <Layers width={canvasWidth()} height={MAC_DOCK_CANVAS_H} alignment="bottomCenter" pointerEvents="box-none">
        {/* Frosted GPU glass shelf dynamically tracking the magnified dock width */}
        <Col width="100%" height="100%" align="center" justify="end" padding={{ bottom: MAC_SHELF_BOTTOM }} pointerEvents="none">
          <Rect
            width={shelfWidth()}
            height={MAC_SHELF_H}
            pointerEvents="none"
            accessibility={false}
            style={{
              fill: pal().dockFill,
              backdropEffect: { name: "blur", params: { blur: 16 } },
              radius: isMac() ? 18 : 15,
              border: { width: 1, color: pal().dockBorder },
              shadow: [
                { color: rawColor("#00000058"), offsetY: 12, blur: 26, spread: -4 },
                { inset: true, color: pal().dockHighlight, offsetY: 0.75, blur: 0 },
              ],
            }}
          />
        </Col>

        {/* Continuous Gaussian spring-magnified icons, running dots, divider, Trash, and floating caret tooltip */}
        <Canvas
          width={canvasWidth()}
          height={MAC_DOCK_CANVAS_H}
          pointerEvents="auto"
          cursor={hoverX() !== undefined ? "pointer" : "default"}
          onPointerLeave={() => setHoverX(undefined)}
          interact={interact(target => [
            target.on("pointermove", event => {
              if (event.buttons !== 0) return
              const shelfTop = MAC_DOCK_CANVAS_H - MAC_SHELF_BOTTOM - MAC_SHELF_H
              if (event.position.y >= shelfTop - 16) setHoverX(event.position.x)
              else setHoverX(undefined)
            }),
            target.on("pointerdown", down => {
              handlePointer(down)
              const offMove = target.on("pointermove", mv => handlePointer(mv))
              const finish = (ev: PointerInputEvent) => { offMove(); offUp(); offCancel(); handlePointer(ev) }
              const offUp = target.on("pointerup", finish)
              const offCancel = target.on("pointercancel", finish)
            }),
          ])}
          accessibility={() => {
            const nodes: AccessibilityProps[] = []
            for (const item of lastSlots) {
              if (item.slot.kind === "sep") continue
              nodes.push({
                key: `dock-${item.slot.id}`,
                role: "button",
                label: item.slot.label,
                bounds: { x: item.x, y: item.y, width: item.size, height: item.size },
                onPress: () => {
                  if (item.slot.kind === "trash") props.onTrashPress()
                  else if (item.slot.app) props.onAppPress(item.slot.app.id)
                },
              })
            }
            return nodes
          }}
          draw={(canvas, { width, height }) => {
            const os = props.platform()
            const palette = pal()
            const list = slots()
            const mouseX = hoverX()
            const bounces = bounceAt()
            const now = performance.now()
            const base = os === "macos" ? MAC_BASE_ICON : 36
            const gap = os === "macos" ? MAC_ICON_GAP : 8
            const maxScale = os === "macos" ? MAC_MAX_SCALE : 1.16

            // First compute rest centers so Gaussian weights stay smooth and non-jittery
            let restTotal = 0
            const restWidths: number[] = []
            for (const slot of list) {
              const w = slot.kind === "sep" ? 12 : base
              restWidths.push(w)
              restTotal += w
            }
            restTotal += Math.max(0, list.length - 1) * gap
            let restCursor = (width - restTotal) / 2
            const restCenters: number[] = []
            for (let i = 0; i < list.length; i++) {
              restCenters.push(restCursor + restWidths[i] / 2)
              restCursor += restWidths[i] + gap
            }

            // Compute spring-smoothed scale per slot
            const scales: number[] = []
            let totalWidth = 0
            for (let i = 0; i < list.length; i++) {
              const slot = list[i]
              if (slot.kind === "sep") {
                scales.push(1)
                totalWidth += 12
                continue
              }
              let targetScale = 1
              if (mouseX !== undefined) {
                const dist = Math.abs(mouseX - restCenters[i])
                const weight = Math.exp(-(dist * dist) / (2 * MAC_GAUSS_SIGMA * MAC_GAUSS_SIGMA))
                targetScale = 1 + (maxScale - 1) * weight
              }
              const s = canvas.animated(`dock-s:${slot.id}`, targetScale, spring({ responseMs: 180, dampingRatio: 0.78 }))
              scales.push(s)
              totalWidth += base * s
            }
            totalWidth += Math.max(0, list.length - 1) * gap

            // Update frosted glass shelf width smoothly
            const targetShelf = Math.round(totalWidth + 22)
            if (Math.abs(targetShelf - untracked(shelfWidth)) >= 1) {
              setShelfWidth(targetShelf)
              props.onShelfWidthChange?.(targetShelf)
            }

            const shelfBottomY = height - MAC_SHELF_BOTTOM
            const baseBottomY = shelfBottomY - 9
            let cursor = (width - totalWidth) / 2
            const computed: ComputedSlot[] = []
            let hoveredSlot: ComputedSlot | undefined

            for (let i = 0; i < list.length; i++) {
              const slot = list[i]
              const s = scales[i]
              if (slot.kind === "sep") {
                const sx = cursor + 6
                canvas.fillRect(sx, shelfBottomY - MAC_SHELF_H + 11, 1, MAC_SHELF_H - 22, palette.dockBorder)
                computed.push({ slot, x: cursor, y: baseBottomY - base, size: 12, centerX: sx })
                cursor += 12 + gap
                continue
              }

              const size = base * s
              const started = bounces[slot.id] ?? 0
              const elapsed = started > 0 ? now - started : 9999
              const bounceOffset = elapsed < 420 ? Math.sin((elapsed / 420) * Math.PI) * 10 : 0
              const lift = (size - base) * 0.25 + bounceOffset
              const x = cursor
              const y = baseBottomY - size - lift
              const entry: ComputedSlot = { slot, x, y, size, centerX: x + size / 2 }
              computed.push(entry)

              // Soft elevation drop shadow beneath icon
              const shadowPad = 2
              canvas.fillRect(x + shadowPad, y + size * 0.14, size - shadowPad * 2, size * 0.92, rawColor("#00000038"), size * 0.24)

              if (slot.kind === "trash") {
                drawMacTrashIcon(canvas, { x, y, width: size, height: size })
              } else if (slot.app) {
                drawAppIcon(canvas, slot.app, { x, y, width: size, height: size })
              }

              // Running indicator dot beneath icon
              if (slot.running) {
                const dotColor = os === "linux" ? rawColor("#e95420") : palette.barFg
                canvas.fillCircle(x + size / 2, shelfBottomY - 4.5, 2.1, dotColor)
              }

              if (mouseX !== undefined && mouseX >= x - 3 && mouseX <= x + size + 3) {
                hoveredSlot = entry
              }

              cursor += size + gap
            }

            lastSlots = computed

            // Floating macOS tooltip pill with downward caret arrow above hovered icon
            if (hoveredSlot && hoveredSlot.slot.label) {
              const label = hoveredSlot.slot.label
              const textW = canvas.measureText(label, TOOLTIP_FONT)
              const tipW = Math.ceil(textW + 18)
              const tipH = 22
              const tipX = Math.max(4, Math.min(width - tipW - 4, hoveredSlot.centerX - tipW / 2))
              const tipY = Math.max(2, hoveredSlot.y - tipH - 9)
              canvas.fillRect(tipX, tipY, tipW, tipH, palette.panelFill, 6)
              canvas.strokeRect(tipX, tipY, tipW, tipH, palette.panelBorder, 0.75, 6)
              // Downward caret triangle
              const cx = hoveredSlot.centerX
              canvas.beginPath()
              canvas.moveTo(cx - 4.5, tipY + tipH - 0.5)
              canvas.lineTo(cx + 4.5, tipY + tipH - 0.5)
              canvas.lineTo(cx, tipY + tipH + 4.5)
              canvas.closePath()
              canvas.fill(palette.panelFill)
              canvas.fillText(label, tipX + 9, tipY + 4, {
                font: TOOLTIP_FONT,
                lineHeight: 14,
                color: palette.panelFg,
              })
            }
          }}
        />
      </Layers>
    </Row>
  )
}

function WindowsTaskbar(props: DesktopDockProps): Child {
  const pal = () => chromePalette("windows", props.themeMode())
  const clockLabel = () => {
    void props.clockTick()
    return formatOsClock("windows")
  }

  return (
    <Layers
      width="100%"
      height={46}
      alignment="center"
      style={{
        fill: pal().barFill,
        backdropEffect: { name: "blur", params: { blur: 18 } },
        borderTop: { width: 1, color: pal().barBorder },
      }}
    >
      {/* Centered Start + App Icons */}
      <Row height={46} align="center" gap={4}>
        <Row
          width={38}
          height={36}
          align="center"
          justify="center"
          cursor="pointer"
          style={{
            fill: "transparent",
            radius: 6,
            hover: { fill: pal().hoverFill },
          }}
          accessibility={{ role: "button", label: "Windows Start" }}
          onClick={event => props.onWindowsStartPress(event.canvasPosition.x)}
        >
          <Canvas
            width={16}
            height={16}
            accessibility={false}
            draw={(canvas, { width }) => {
              drawWindowsStartGlyph(canvas, 0, 0, width, pal().accent)
            }}
          />
        </Row>

        <For each={props.items()}>
          {item => (
            <Col
              width={40}
              height={38}
              align="center"
              justify="center"
              cursor="pointer"
              style={{
                fill: item.active ? pal().hoverFill : "transparent",
                radius: 6,
                hover: { fill: pal().hoverFill },
              }}
              accessibility={{ role: "button", label: item.app.name }}
              onClick={() => props.onAppPress(item.app.id)}
            >
              <Canvas
                width={24}
                height={24}
                accessibility={false}
                draw={(canvas, { width, height }) => {
                  drawAppIcon(canvas, item.app, { x: 0, y: 0, width, height })
                }}
              />
              <Show when={item.running}>
                <Rect
                  width={item.active ? 14 : 5}
                  height={3}
                  accessibility={false}
                  style={{
                    fill: item.active ? pal().accent : pal().barMuted,
                    radius: 1.5,
                  }}
                />
              </Show>
            </Col>
          )}
        </For>
      </Row>

      {/* Right-aligned per-app tray icons + Quick Settings + Clock */}
      <Row width="100%" height={46} align="center" padding={{ left: 12, right: 12 }} pointerEvents="box-none">
        <Spacer />
        <Row align="center" gap={3} pointerEvents="auto">
          <For each={props.trayButtons()}>
            {tray => (
              <Row
                height={28}
                padding={{ left: 7, right: 7 }}
                gap={5}
                align="center"
                cursor="pointer"
                style={{
                  fill: tray.open ? pal().hoverFill : "transparent",
                  radius: 5,
                  hover: { fill: pal().hoverFill },
                }}
                accessibility={{ role: "button", label: tray.label }}
                onClick={event => tray.onPress(event.canvasPosition.x)}
              >
                <Canvas
                  width={14}
                  height={14}
                  accessibility={false}
                  draw={(canvas, size) => {
                    if (tray.drawIcon) tray.drawIcon(canvas, size, pal().barFg)
                    else if (tray.iconSvg) canvas.drawSvg(tray.iconSvg, 0, 0, size.width, size.height, "contain")
                    else drawDefaultTrayGlyph(canvas, size, pal().barFg)
                  }}
                />
                <Show when={tray.badge.length > 0}>
                  <Text text={tray.badge} accessibility={false} font={CLOCK_FONT} color={pal().barFg} />
                </Show>
              </Row>
            )}
          </For>

          <Row
            height={28}
            padding={{ left: 7, right: 7 }}
            align="center"
            cursor="pointer"
            style={{
              fill: props.controlCenterOpen() ? pal().hoverFill : "transparent",
              radius: 5,
              hover: { fill: pal().hoverFill },
            }}
            accessibility={{ role: "button", label: "Windows Quick Settings" }}
            onClick={event => props.onControlCenterPress(event.canvasPosition.x)}
          >
            <Canvas
              width={15}
              height={15}
              accessibility={false}
              draw={(canvas, { width }) => drawWifiGlyph(canvas, 0, 0, width, pal().barFg)}
            />
          </Row>

          <Row padding={{ left: 6, right: 4 }} align="center">
            <Text text={clockLabel()} font={CLOCK_FONT} color={pal().barFg} />
          </Row>
        </Row>
      </Row>
    </Layers>
  )
}

export function DesktopDock(props: DesktopDockProps): Child {
  return (
    <Show when={props.platform() === "windows"} fallback={<MacLinuxDock {...props} />}>
      <WindowsTaskbar {...props} />
    </Show>
  )
}

export type { SimulatedAppTray }
