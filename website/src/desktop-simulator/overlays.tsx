/** @jsxImportSource @sunglint/ui */
import {
  Canvas, Col, For, Layers, Rect, Row, Show, Spacer, Text, createSignal, rawColor,
  type Child,
} from "@sunglint/ui"
import { chromePalette } from "./chrome-colors"
import { drawAppIcon, drawWifiGlyph } from "./icons"
import type {
  DesktopPlatform, SimulatedAppDescriptor, SimulatedMenuItem, SimulatedNotification, SimulatorThemeMode,
} from "./types"

const FONT_BADGE = "600 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
const FONT_ITEM = "500 12.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
const FONT_SHORTCUT = "400 11.5px -apple-system, BlinkMacSystemFont, ui-monospace, monospace"
const FONT_TITLE = "600 12.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
const FONT_BODY = "400 12px -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
const FONT_META = "500 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif"

export interface DropdownMenuPopoverProps {
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  readonly headerTitle?: string
  readonly items: readonly SimulatedMenuItem[]
  readonly width?: number
  readonly onSelectItem: (item: SimulatedMenuItem) => void
}

const MENU_MIN_WIDTH = 232
const MENU_MAX_WIDTH = 340
const MENU_PADDING = 4
const MENU_ROW_GAP = 1
const MENU_ITEM_HEIGHT = 28
const MENU_HEADER_HEIGHT = 28
const MENU_SEPARATOR_HEIGHT = 9

export function measureDropdownMenuSize(
  items: readonly SimulatedMenuItem[],
  headerTitle?: string,
): { readonly width: number; readonly height: number } {
  let maxTextWidth = 0
  for (const item of items) {
    if (item.type === "separator") continue
    const labelLen = (item.checked ? 2 : 0) + (item.label?.length ?? 0)
    const shortcutLen = item.shortcut ? item.shortcut.length + 2 : 0
    const estWidth = Math.ceil(labelLen * 7.2 + shortcutLen * 7.2 + 40)
    if (estWidth > maxTextWidth) maxTextWidth = estWidth
  }
  if (headerTitle) {
    maxTextWidth = Math.max(maxTextWidth, Math.ceil(headerTitle.length * 6.8 + 28))
  }
  const width = Math.max(MENU_MIN_WIDTH, Math.min(MENU_MAX_WIDTH, maxTextWidth))

  const rowCount = items.length + (headerTitle ? 1 : 0)
  let height = MENU_PADDING * 2 + Math.max(0, rowCount - 1) * MENU_ROW_GAP
  if (headerTitle) height += MENU_HEADER_HEIGHT
  for (const item of items) {
    height += item.type === "separator" ? MENU_SEPARATOR_HEIGHT : MENU_ITEM_HEIGHT
  }
  return { width, height }
}

export function DropdownMenuPopover(props: DropdownMenuPopoverProps): Child {
  const pal = () => chromePalette(props.platform(), props.themeMode())
  const [hoveredIndex, setHoveredIndex] = createSignal(-1)
  const menuWidth = () => props.width ?? measureDropdownMenuSize(props.items, props.headerTitle).width

  return (
    <Layers
      width={menuWidth()}
      alignment="topStart"
      style={{
        fill: pal().panelFill,
        backdropEffect: { name: "blur", params: { blur: 22 } },
        radius: props.platform() === "windows" ? 7 : 8,
        border: { width: 0.75, color: pal().panelBorder },
        shadow: [{ color: rawColor("#00000075"), offsetY: 16, blur: 38, spread: -8 }],
      }}
    >
      <Col width="100%" padding={MENU_PADDING} gap={MENU_ROW_GAP}>
      <Show when={Boolean(props.headerTitle)}>
        <Row
          height={MENU_HEADER_HEIGHT}
          padding={{ left: 10, right: 10 }}
          align="center"
          style={{ borderBottom: { width: 0.75, color: pal().panelBorder } }}
        >
          <Text
            text={props.headerTitle ?? ""}
            font={FONT_BADGE}
            lineHeight={16}
            maxLines={1}
            overflow="ellipsis"
            color={pal().panelMuted}
          />
        </Row>
      </Show>

      <For each={props.items}>
        {(item, idx) => {
          if (item.type === "separator") {
            return (
              <Row height={MENU_SEPARATOR_HEIGHT} padding={{ top: 4, bottom: 4, left: 8, right: 8 }} accessibility={false}>
                <Rect width="100%" height={1} accessibility={false} style={{ fill: pal().panelBorder }} />
              </Row>
            )
          }
          const hovered = () => !item.disabled && hoveredIndex() === idx()
          const label = `${item.checked ? "✓ " : ""}${item.label ?? ""}`
          return (
            <Row
              width="100%"
              height={MENU_ITEM_HEIGHT}
              padding={{ left: 10, right: 10 }}
              gap={12}
              align="center"
              cursor={item.disabled ? "default" : "pointer"}
              opacity={item.disabled ? 0.42 : 1}
              style={{
                fill: hovered() ? pal().accent : "transparent",
                radius: 4.5,
              }}
              onPointerEnter={() => setHoveredIndex(idx())}
              onPointerLeave={() => { if (hoveredIndex() === idx()) setHoveredIndex(-1) }}
              accessibility={{
                role: "menuitem",
                label: item.label ?? "",
                disabled: item.disabled,
                onPress: () => {
                  if (!item.disabled) props.onSelectItem(item)
                },
              }}
              onClick={event => {
                event.stopPropagation()
                if (!item.disabled) props.onSelectItem(item)
              }}
            >
              <Text
                text={label}
                accessibility={false}
                grow={1}
                minWidth={0}
                maxLines={1}
                overflow="ellipsis"
                font={FONT_ITEM}
                lineHeight={18}
                color={hovered() ? rawColor("#ffffff") : pal().panelFg}
              />
              <Show when={Boolean(item.shortcut)}>
                <Text
                  text={item.shortcut ?? ""}
                  accessibility={false}
                  shrink={0}
                  maxLines={1}
                  font={FONT_SHORTCUT}
                  lineHeight={16}
                  color={hovered() ? rawColor("#ffffffdd") : pal().panelMuted}
                />
              </Show>
            </Row>
          )
        }}
      </For>
      </Col>
    </Layers>
  )
}

export interface ControlCenterPopoverProps {
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  readonly fullscreen?: () => boolean
  readonly onSelectPlatform?: (platform: DesktopPlatform) => void
  readonly onToggleTheme: () => void
  readonly onToggleFullscreen?: () => void
  readonly onSendTestNotification: () => void
  readonly onClose: () => void
}

const OS_CHOICES: readonly { readonly id: DesktopPlatform; readonly label: string }[] = [
  { id: "macos", label: "macOS" },
  { id: "windows", label: "Windows" },
  { id: "linux", label: "Linux" },
]

export function ControlCenterPopover(props: ControlCenterPopoverProps): Child {
  const pal = () => chromePalette(props.platform(), props.themeMode())
  const isDark = () => props.themeMode() === "dark"
  const isFs = () => props.fullscreen?.() ?? false

  return (
    <Layers
      width={276}
      alignment="topStart"
      style={{
        fill: pal().panelFill,
        backdropEffect: { name: "blur", params: { blur: 22 } },
        radius: props.platform() === "windows" ? 8 : 14,
        border: { width: 0.75, color: pal().panelBorder },
        shadow: [{ color: rawColor("#00000078"), offsetY: 18, blur: 42, spread: -8 }],
      }}
    >
      <Col width="100%" padding={10} gap={8}>
      <Row gap={8} align="stretch">
        {/* Wi-Fi Tile */}
        <Row
          grow={1}
          padding={{ top: 9, bottom: 9, left: 10, right: 10 }}
          gap={8}
          align="center"
          cursor="pointer"
          style={{
            fill: pal().hoverFill,
            radius: 10,
            border: { width: 0.75, color: pal().panelBorder },
          }}
          accessibility={{ role: "button", label: "Wi-Fi Sunglint 6E", onPress: props.onClose }}
          onClick={event => { event.stopPropagation(); props.onClose() }}
        >
          <Row width={26} height={26} align="center" justify="center" style={{ fill: pal().accent, radius: 13 }}>
            <Canvas
              width={14}
              height={14}
              accessibility={false}
              draw={(canvas, { width }) => drawWifiGlyph(canvas, 0, 0, width, rawColor("#ffffff"))}
            />
          </Row>
          <Col gap={1}>
            <Text text="Wi-Fi" accessibility={false} font={FONT_TITLE} color={pal().panelFg} />
            <Text text="Sunglint 6E" accessibility={false} font={FONT_META} color={pal().panelMuted} />
          </Col>
        </Row>

        {/* Display Appearance Toggle Tile */}
        <Row
          grow={1}
          padding={{ top: 9, bottom: 9, left: 10, right: 10 }}
          gap={8}
          align="center"
          cursor="pointer"
          style={{
            fill: pal().hoverFill,
            radius: 10,
            border: { width: 0.75, color: pal().panelBorder },
          }}
          accessibility={{ role: "button", label: "Toggle Display Appearance", onPress: props.onToggleTheme }}
          onClick={event => { event.stopPropagation(); props.onToggleTheme() }}
        >
          <Row
            width={26}
            height={26}
            align="center"
            justify="center"
            style={{ fill: isDark() ? pal().accent : pal().panelBorder, radius: 13 }}
          >
            <Text text={isDark() ? "☾" : "☀"} accessibility={false} font={FONT_TITLE} color={isDark() ? rawColor("#ffffff") : pal().panelFg} />
          </Row>
          <Col gap={1}>
            <Text text="Display" accessibility={false} font={FONT_TITLE} color={pal().panelFg} />
            <Text text={isDark() ? "Dark Mode" : "Light Mode"} accessibility={false} font={FONT_META} color={pal().panelMuted} />
          </Col>
        </Row>
      </Row>

      {/* OS Environment Switcher (stays reachable inside true fullscreen!) */}
      <Show when={Boolean(props.onSelectPlatform)}>
        <Row
          width="100%"
          padding={3}
          gap={3}
          style={{
            fill: pal().hoverFill,
            radius: 9,
            border: { width: 0.75, color: pal().panelBorder },
          }}
        >
          <For each={OS_CHOICES}>
            {choice => {
              const active = () => props.platform() === choice.id
              return (
                <Row
                  grow={1}
                  padding={{ top: 5, bottom: 5, left: 6, right: 6 }}
                  align="center"
                  justify="center"
                  cursor="pointer"
                  style={{
                    fill: active() ? pal().accent : "transparent",
                    radius: 6.5,
                  }}
                  accessibility={{
                    role: "button",
                    label: `Switch to ${choice.label}`,
                    checked: active(),
                    onPress: () => props.onSelectPlatform?.(choice.id),
                  }}
                  onClick={event => {
                    event.stopPropagation()
                    props.onSelectPlatform?.(choice.id)
                  }}
                >
                  <Text
                    text={choice.label}
                    accessibility={false}
                    font={FONT_BADGE}
                    color={active() ? rawColor("#ffffff") : pal().panelFg}
                  />
                </Row>
              )
            }}
          </For>
        </Row>
      </Show>

      {/* True Fullscreen Toggle Row */}
      <Show when={Boolean(props.onToggleFullscreen)}>
        <Row
          width="100%"
          padding={{ top: 6, bottom: 6, left: 10, right: 10 }}
          align="center"
          cursor="pointer"
          style={{
            fill: "transparent",
            radius: 7,
            hover: { fill: pal().accent },
          }}
          accessibility={{
            role: "button",
            label: isFs() ? "Exit Fullscreen" : "Enter Fullscreen",
            onPress: () => props.onToggleFullscreen?.(),
          }}
          onClick={event => {
            event.stopPropagation()
            props.onToggleFullscreen?.()
          }}
        >
          <Text
            text={isFs() ? "Exit Fullscreen" : "Enter Fullscreen"}
            accessibility={false}
            font={FONT_ITEM}
            color={pal().panelFg}
          />
          <Spacer />
          <Text
            text={isFs() ? "ESC" : "FULL"}
            accessibility={false}
            font={FONT_SHORTCUT}
            color={pal().panelMuted}
          />
        </Row>
      </Show>

      {/* Send Test OS Notification Row */}
      <Row
        width="100%"
        padding={{ top: 6, bottom: 6, left: 10, right: 10 }}
        align="center"
        cursor="pointer"
        style={{
          fill: "transparent",
          radius: 7,
          hover: { fill: pal().accent },
        }}
        accessibility={{ role: "button", label: "Send OS Notification", onPress: props.onSendTestNotification }}
        onClick={event => { event.stopPropagation(); props.onSendTestNotification() }}
      >
        <Text text="Send OS Notification" accessibility={false} font={FONT_ITEM} color={pal().panelFg} />
        <Spacer />
        <Text text={props.platform().toUpperCase()} accessibility={false} font={FONT_SHORTCUT} color={pal().panelMuted} />
      </Row>
      </Col>
    </Layers>
  )
}

export interface TrayWindowPopoverProps {
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  readonly width: number
  readonly height: number
  readonly content: Child
}

export function TrayWindowPopover(props: TrayWindowPopoverProps): Child {
  const pal = () => chromePalette(props.platform(), props.themeMode())
  const radius = () => (props.platform() === "windows" ? 8 : 12)

  return (
    <Col
      width={props.width}
      height={props.height}
      clip
      align="stretch"
      style={{
        fill: pal().windowFill,
        radius: radius(),
        border: { width: 0.75, color: pal().panelBorder },
        shadow: [{ color: rawColor("#00000088"), offsetY: 20, blur: 48, spread: -10 }],
      }}
    >
      {props.content}
    </Col>
  )
}

export interface ActiveToast {
  readonly id: number
  readonly appName: string
  readonly app?: SimulatedAppDescriptor
  readonly notification: SimulatedNotification
}

export interface NotificationStackProps {
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  readonly toasts: () => readonly ActiveToast[]
  readonly onPressToast: (toast: ActiveToast) => void
}

export function NotificationStack(props: NotificationStackProps): Child {
  const pal = () => chromePalette(props.platform(), props.themeMode())
  const radius = () => (props.platform() === "windows" ? 8 : 15)

  return (
    <Col width={324} gap={8} pointerEvents="box-none">
      <For each={props.toasts()}>
        {toast => (
          <Layers
            width="100%"
            alignment="topStart"
            cursor="pointer"
            pointerEvents="auto"
            style={{
              fill: pal().panelFill,
              backdropEffect: { name: "blur", params: { blur: 20 } },
              radius: radius(),
              border: { width: 0.75, color: pal().panelBorder },
              shadow: [{ color: rawColor("#00000066"), offsetY: 14, blur: 34, spread: -8 }],
            }}
            accessibility={{
              role: "button",
              label: `${toast.notification.title}: ${toast.notification.body}`,
              onPress: () => props.onPressToast(toast),
            }}
            onClick={event => {
              event.stopPropagation()
              props.onPressToast(toast)
            }}
          >
            <Row
              width="100%"
              padding={{ top: 11, bottom: 11, left: 12, right: 12 }}
              gap={10}
              align="start"
            >
            <Show when={Boolean(toast.app)}>
              <Canvas
                width={32}
                height={32}
                accessibility={false}
                draw={(canvas, { width, height }) => {
                  if (toast.app) drawAppIcon(canvas, toast.app, { x: 0, y: 0, width, height })
                }}
              />
            </Show>
            <Col grow={1} gap={2}>
              <Row align="center" gap={6}>
                <Text
                  text={toast.notification.subtitle ? `${toast.appName} · ${toast.notification.subtitle}` : toast.appName}
                  accessibility={false}
                  font={FONT_META}
                  color={pal().panelMuted}
                  maxLines={1}
                />
                <Spacer />
                <Text text="now" accessibility={false} font={FONT_META} color={pal().panelMuted} />
              </Row>
              <Text text={toast.notification.title} accessibility={false} font={FONT_TITLE} color={pal().panelFg} maxLines={1} />
              <Text text={toast.notification.body} accessibility={false} font={FONT_BODY} color={pal().panelMuted} maxLines={2} />
            </Col>
            </Row>
          </Layers>
        )}
      </For>
    </Col>
  )
}
