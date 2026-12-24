/** @jsxImportSource @sunglint/ui */
import {
  Canvas, For, Layers, Row, Show, Spacer, Text,
  type Child,
} from "@sunglint/ui"
import { chromePalette, formatOsClock } from "./chrome-colors"
import type { TrayButtonSummary } from "./dock"
import { drawAppleGlyph, drawControlCenterGlyph, drawDefaultTrayGlyph, drawWifiGlyph } from "./icons"
import type { DesktopPlatform, SimulatedMenu, SimulatorThemeMode } from "./types"

export interface DesktopTopBarProps {
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  readonly activeAppName: () => string
  readonly menus: () => readonly SimulatedMenu[]
  readonly trayButtons: () => readonly TrayButtonSummary[]
  readonly openPopoverKey: () => string | undefined
  readonly clockTick: () => number
  readonly onAppleMenuPress: (anchorX: number, hoverOnly?: boolean) => void
  readonly onAppMenuPress: (anchorX: number, hoverOnly?: boolean) => void
  readonly onMenuPress: (menu: SimulatedMenu, anchorX: number, hoverOnly?: boolean) => void
  readonly onLinuxActivitiesPress: () => void
  readonly onLinuxAppMenuPress: (anchorX: number) => void
  readonly onControlCenterPress: (anchorX: number) => void
}

const MENU_FONT = "500 12.5px -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif"
const MENU_BOLD_FONT = "700 12.5px -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif"
const BADGE_FONT = "600 11px -apple-system, BlinkMacSystemFont, ui-monospace, monospace"

export function DesktopTopBar(props: DesktopTopBarProps): Child {
  const pal = () => chromePalette(props.platform(), props.themeMode())
  const barHeight = () => (props.platform() === "linux" ? 30 : 28)
  const clockLabel = () => {
    void props.clockTick()
    return formatOsClock(props.platform())
  }
  const isMenuScrubbing = () => {
    const key = props.openPopoverKey()
    return Boolean(key && (key === "sys" || key === "app-menu" || key.startsWith("menu:")))
  }

  return (
    <Show when={props.platform() !== "windows"}>
      <Layers
        width="100%"
        height={barHeight()}
        alignment="center"
        style={{
          fill: pal().barFill,
          backdropEffect: { name: "blur", params: { blur: 18 } },
          borderBottom: { width: 0.75, color: pal().barBorder },
        }}
      >
        {/* Linux centered clock */}
        <Show when={props.platform() === "linux"}>
          <Row align="center" pointerEvents="none">
            <Text text={clockLabel()} font={MENU_FONT} color={pal().barFg} />
          </Row>
        </Show>

        {/* Left menus + Right per-app trays & OS status */}
        <Row width="100%" height={barHeight()} align="center" padding={{ left: 8, right: 8 }}>
          {/* Left menu items */}
          <Show
            when={props.platform() === "macos"}
            fallback={
              <Row align="center" gap={2}>
                <Row
                  height={22}
                  padding={{ left: 9, right: 9 }}
                  align="center"
                  cursor="pointer"
                  style={{ fill: "transparent", radius: 5, hover: { fill: pal().hoverFill } }}
                  accessibility={{ role: "button", label: "Activities" }}
                  onClick={() => props.onLinuxActivitiesPress()}
                >
                  <Text text="Activities" accessibility={false} font={MENU_BOLD_FONT} color={pal().barFg} />
                </Row>
                <Row
                  height={22}
                  padding={{ left: 9, right: 9 }}
                  align="center"
                  cursor="pointer"
                  style={{
                    fill: props.openPopoverKey() === "linux-app" ? pal().hoverFill : "transparent",
                    radius: 5,
                    hover: { fill: pal().hoverFill },
                  }}
                  accessibility={{ role: "button", label: props.activeAppName() }}
                  onClick={event => props.onLinuxAppMenuPress(event.canvasPosition.x)}
                >
                  <Text text={props.activeAppName()} accessibility={false} font={MENU_FONT} color={pal().barFg} />
                </Row>
              </Row>
            }
          >
            <Row align="center" gap={1}>
              {/* Apple Menu */}
              <Row
                height={22}
                padding={{ left: 10, right: 10 }}
                align="center"
                cursor="pointer"
                style={{
                  fill: props.openPopoverKey() === "sys" ? pal().hoverFill : "transparent",
                  radius: 4.5,
                  hover: { fill: pal().hoverFill },
                }}
                accessibility={{ role: "button", label: "Apple menu" }}
                onClick={event => props.onAppleMenuPress(event.canvasPosition.x - event.position.x)}
                onPointerEnter={event => {
                  if (isMenuScrubbing() && props.openPopoverKey() !== "sys") {
                    props.onAppleMenuPress(event.canvasPosition.x - event.position.x, true)
                  }
                }}
              >
                <Canvas
                  width={12}
                  height={14}
                  accessibility={false}
                  draw={(canvas, { width, height }) => drawAppleGlyph(canvas, 0, 0, width, height, pal().barFg)}
                />
              </Row>

              {/* Active Application Bold Menu */}
              <Row
                height={22}
                padding={{ left: 9, right: 9 }}
                align="center"
                cursor="pointer"
                style={{
                  fill: props.openPopoverKey() === "app-menu" ? pal().hoverFill : "transparent",
                  radius: 4.5,
                  hover: { fill: pal().hoverFill },
                }}
                accessibility={{ role: "button", label: props.activeAppName() }}
                onClick={event => props.onAppMenuPress(event.canvasPosition.x - event.position.x)}
                onPointerEnter={event => {
                  if (isMenuScrubbing() && props.openPopoverKey() !== "app-menu") {
                    props.onAppMenuPress(event.canvasPosition.x - event.position.x, true)
                  }
                }}
              >
                <Text text={props.activeAppName()} accessibility={false} font={MENU_BOLD_FONT} color={pal().barFg} />
              </Row>

              {/* Dynamic Application Menus (File / View / Window / etc.) */}
              <For each={props.menus()}>
                {menu => {
                  const key = `menu:${menu.label}`
                  return (
                    <Row
                      height={22}
                      padding={{ left: 9, right: 9 }}
                      align="center"
                      cursor="pointer"
                      style={{
                        fill: props.openPopoverKey() === key ? pal().hoverFill : "transparent",
                        radius: 4.5,
                        hover: { fill: pal().hoverFill },
                      }}
                      accessibility={{ role: "button", label: menu.label }}
                      onClick={event => props.onMenuPress(menu, event.canvasPosition.x - event.position.x)}
                      onPointerEnter={event => {
                        if (isMenuScrubbing() && props.openPopoverKey() !== key) {
                          props.onMenuPress(menu, event.canvasPosition.x - event.position.x, true)
                        }
                      }}
                    >
                      <Text text={menu.label} accessibility={false} font={MENU_FONT} color={pal().barFg} />
                    </Row>
                  )
                }}
              </For>
            </Row>
          </Show>

          <Spacer />

          {/* Right status & per-app on-demand trays ONLY */}
          <Row align="center" gap={2}>
            <For each={props.trayButtons()}>
              {tray => (
                <Row
                  height={22}
                  padding={{ left: 7, right: 7 }}
                  gap={5}
                  align="center"
                  cursor="pointer"
                  style={{
                    fill: tray.open ? pal().hoverFill : "transparent",
                    radius: 4.5,
                    hover: { fill: pal().hoverFill },
                  }}
                  accessibility={{ role: "button", label: tray.label }}
                  onClick={event => tray.onPress(event.canvasPosition.x - event.position.x + event.size.width)}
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
                    <Text text={tray.badge} accessibility={false} font={BADGE_FONT} color={pal().barFg} />
                  </Show>
                </Row>
              )}
            </For>

            {/* Authentic monochrome Wi-Fi glyph */}
            <Row height={22} padding={{ left: 6, right: 6 }} align="center" accessibility={false}>
              <Canvas
                width={14}
                height={14}
                accessibility={false}
                draw={(canvas, { width }) => drawWifiGlyph(canvas, 0, 0, width, pal().barFg)}
              />
            </Row>

            {/* Control Center / Quick Settings */}
            <Row
              height={22}
              padding={{ left: 7, right: 7 }}
              align="center"
              cursor="pointer"
              style={{
                fill: props.openPopoverKey() === "control-center" ? pal().hoverFill : "transparent",
                radius: 4.5,
                hover: { fill: pal().hoverFill },
              }}
              accessibility={{ role: "button", label: props.platform() === "macos" ? "Control Center" : "Quick Settings" }}
              onClick={event => props.onControlCenterPress(event.canvasPosition.x - event.position.x + event.size.width)}
            >
              <Canvas
                width={14}
                height={14}
                accessibility={false}
                draw={(canvas, { width }) => drawControlCenterGlyph(canvas, 0, 0, width, pal().barFg)}
              />
            </Row>

            {/* macOS Date & Time */}
            <Show when={props.platform() === "macos"}>
              <Row padding={{ left: 6, right: 4 }} align="center">
                <Text text={clockLabel()} font={MENU_FONT} color={pal().barFg} />
              </Row>
            </Show>
          </Row>
        </Row>
      </Layers>
    </Show>
  )
}
