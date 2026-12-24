/** @jsxImportSource @sunglint/ui */
import {
  Col, Rect, Row, Show, Text,
  createRenderEffect, createSignal, rawColor,
  type Child, type ClassList, type ClassValue, type ContainerProps, type PointerInputEvent,
  type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { Input } from "./input"
import { pointerSessionInteract, usePressable } from "./interact-hooks"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { OverlayPanel, anchoredOverlayTransition } from "./overlay"
import { useColorPicker } from "./primitive/color-picker"
import { attachControlRegistration, type ControlHandle } from "./primitive/label"

export type ColorPickerSize = "sm" | "md" | "lg"

/** Reusable `<ColorPicker>` trigger button variants compiled at build time via `cva`. */
export const colorPickerTriggerVariants = cva(
  "items-center rounded-md transition-all duration-150 focus-visible:ring-2 focus-visible:ring-offset-2",
  {
    variants: {
      size: {
        sm: "h-7 px-2 gap-1.5",
        md: "h-8 px-2.5 gap-2",
        lg: "h-10 px-3 gap-2.5 rounded-lg",
      },
      open: {
        true: "",
        false: "",
      },
      invalid: {
        true: "",
        false: "",
      },
      disabled: {
        true: "bg-s2/50 border border-border cursor-default",
        false: "cursor-pointer",
      },
    },
    compoundVariants: [
      {
        disabled: false,
        invalid: true,
        open: true,
        class: "bg-control border border-danger ring-2 ring-danger/25 shadow-xs focus-visible:ring-danger",
      },
      {
        disabled: false,
        invalid: true,
        open: false,
        class: "bg-control border border-danger shadow-xs hover:border-danger-hover focus-visible:ring-danger",
      },
      {
        disabled: false,
        invalid: false,
        open: true,
        class: "bg-control border border-accent ring-2 ring-focus-ring/25 shadow-xs focus-visible:ring-focus-ring",
      },
      {
        disabled: false,
        invalid: false,
        open: false,
        class: "bg-control border border-control-border shadow-xs hover:border-muted-text focus-visible:ring-focus-ring",
      },
    ],
    defaultVariants: {
      size: "md",
      open: false,
      invalid: false,
      disabled: false,
    },
  },
)

/** Reusable `<ColorPicker>` hex value text variants compiled at build time via `cva`. */
export const colorPickerValueVariants = cva("font-mono tabular-nums", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
      lg: "text-sm",
    },
    disabled: {
      true: "text-disabled-text",
      false: "text-text",
    },
  },
  defaultVariants: {
    size: "md",
    disabled: false,
  },
})

/** Reusable `<ColorPicker>` popover inner layout variants compiled at build time via `cva`. */
export const colorPickerContentVariants = cva("p-3 gap-3")

export interface ColorPickerProps {
  id?: ViewId
  /** Controlled hex color string (`"#rrggbb"` or `"#rrggbbaa"`). */
  value?: string
  /** Uncontrolled initial hex color string. Defaults to `"#2563eb"`. */
  defaultValue?: string
  /** Invoked whenever the selected color changes. */
  onChange?: (hex: string) => void
  /** Show the alpha/opacity channel slider and output 8-digit hex (`#rrggbbaa`) when alpha < 1. Defaults to `false`. */
  showAlpha?: boolean
  /** Compact (`sm`: 28 px), default (`md`: 32 px), or large (`lg`: 40 px) height. Defaults to `"md"`. */
  size?: ColorPickerSize
  disabled?: boolean
  invalid?: boolean
  /** Accessible name for the trigger (`role="combobox"`). Falls back to `<Field>` or `<Label>` context. */
  ariaLabel?: string
  controlRef?: ControlHandle
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  grow?: ContainerProps["grow"]
  shrink?: ContainerProps["shrink"]
  alignSelf?: ContainerProps["alignSelf"]
  /** Optional custom footer content (e.g. preset swatches) rendered at the bottom of the popover. */
  children?: Child
}

export interface HsvaColor {
  readonly h: number // 0..360
  readonly s: number // 0..1
  readonly v: number // 0..1
  readonly a: number // 0..1
}

const CHECKER_LIGHT = rawColor("#d4d4d8")
const CHECKER_DARK = rawColor("#71717a")
const WHITE = rawColor("#ffffff")
const WHITE_ZERO = rawColor("#ffffff00")
const BLACK = rawColor("#000000")
const BLACK_ZERO = rawColor("#00000000")
const THUMB_SHADOW = rawColor("#00000055")
const SWATCH_BORDER = rawColor("#00000028")

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function hexByte(n: number): string {
  return clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0")
}

export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = clamp(r, 0, 255) / 255
  const gn = clamp(g, 0, 255) / 255
  const bn = clamp(b, 0, 255) / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let h = 0
  if (d > 1e-6) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6)
    else if (max === gn) h = 60 * ((bn - rn) / d + 2)
    else h = 60 * ((rn - gn) / d + 4)
    if (h < 0) h += 360
  }
  const s = max > 1e-6 ? d / max : 0
  return { h, s, v: max }
}

export function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const hn = ((h % 360) + 360) % 360
  const sn = clamp(s, 0, 1)
  const vn = clamp(v, 0, 1)
  const c = vn * sn
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1))
  const m = vn - c
  let r1 = 0, g1 = 0, b1 = 0
  if (hn < 60) { r1 = c; g1 = x }
  else if (hn < 120) { r1 = x; g1 = c }
  else if (hn < 180) { g1 = c; b1 = x }
  else if (hn < 240) { g1 = x; b1 = c }
  else if (hn < 300) { r1 = x; b1 = c }
  else { r1 = c; b1 = x }
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  }
}

export function parseHexColor(input: string): HsvaColor | undefined {
  let raw = input.trim()
  if (raw.startsWith("#")) raw = raw.slice(1)
  if (!/^[0-9a-fA-F]+$/.test(raw)) return undefined
  let r = 0, g = 0, b = 0, a = 255
  if (raw.length === 3 || raw.length === 4) {
    r = parseInt(raw[0] + raw[0], 16)
    g = parseInt(raw[1] + raw[1], 16)
    b = parseInt(raw[2] + raw[2], 16)
    if (raw.length === 4) a = parseInt(raw[3] + raw[3], 16)
  } else if (raw.length === 6 || raw.length === 8) {
    r = parseInt(raw.slice(0, 2), 16)
    g = parseInt(raw.slice(2, 4), 16)
    b = parseInt(raw.slice(4, 6), 16)
    if (raw.length === 8) a = parseInt(raw.slice(6, 8), 16)
  } else {
    return undefined
  }
  const { h, s, v } = rgbToHsv(r, g, b)
  return { h, s, v, a: a / 255 }
}

export function formatHexColor(color: HsvaColor, showAlpha = false): string {
  const { r, g, b } = hsvToRgb(color.h, color.s, color.v)
  const base = `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`
  if (!showAlpha) return base
  const alphaByte = clamp(Math.round(color.a * 255), 0, 255)
  return alphaByte === 255 ? base : `${base}${hexByte(alphaByte)}`
}

function pureHueHex(h: number): `#${string}` {
  const { r, g, b } = hsvToRgb(h, 1, 1)
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`
}

function rgbOnlyHex(color: HsvaColor): `#${string}` {
  const { r, g, b } = hsvToRgb(color.h, color.s, color.v)
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`
}

function fullHexRgba(color: HsvaColor): `#${string}` {
  const { r, g, b } = hsvToRgb(color.h, color.s, color.v)
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}${hexByte(color.a * 255)}`
}

/** Accessible HSVA GPU color picker backed by `useColorPicker()` with solid elevation tiers and keyboard sliders. */
export function ColorPicker(props: ColorPickerProps): Child {
  const field = useFieldContext()
  const reduced = useReducedMotion()

  const ctrl = useColorPicker({
    value: () => props.value,
    isValueControlled: () => "value" in props,
    defaultValue: props.defaultValue,
    onChange: hex => props.onChange?.(hex),
    alpha: () => Boolean(props.showAlpha),
    disabled: () => Boolean(props.disabled || field?.disabled()),
    invalid: () => Boolean(props.invalid || field?.invalid()),
    ariaLabel: () => props.ariaLabel ?? field?.label(),
  })

  const [hexDraft, setHexDraft] = createSignal(ctrl.hex())
  const [draggingSv, setDraggingSv] = createSignal(false)
  const [draggingHue, setDraggingHue] = createSignal(false)
  const [draggingAlpha, setDraggingAlpha] = createSignal(false)

  const size = () => props.size ?? "md"
  const isDisabled = () => ctrl.disabled()
  const isInvalid = () => ctrl.invalid()
  const showAlpha = () => ctrl.alpha()

  let lastSyncedHex = ctrl.hex()
  createRenderEffect(() => {
    const next = ctrl.hex()
    if (next !== lastSyncedHex) {
      lastSyncedHex = next
      setHexDraft(next)
    }
  })

  const commitHsva = (next: HsvaColor): void => {
    ctrl.setHsva(next)
    const formatted = ctrl.hex()
    lastSyncedHex = formatted
    setHexDraft(formatted)
  }

  const handleHexInput = (raw: string): void => {
    setHexDraft(raw)
    if (ctrl.setHex(raw)) {
      lastSyncedHex = ctrl.hex()
    }
  }

  const handleSvPointer = (event: PointerInputEvent): void => {
    if (isDisabled() || event.button !== 0) return
    const updateFrom = (e: PointerInputEvent) => {
      const s = clamp(e.position.x / Math.max(1, e.size.width), 0, 1)
      const v = clamp(1 - e.position.y / Math.max(1, e.size.height), 0, 1)
      commitHsva({ ...ctrl.hsva(), s, v })
    }
    if (event.type === "down") {
      event.preventDefault()
      setDraggingSv(true)
      updateFrom(event)
    } else if (event.type === "move" && draggingSv()) {
      updateFrom(event)
    } else if (event.type === "up" || event.type === "cancel") {
      setDraggingSv(false)
    }
  }

  const handleHuePointer = (event: PointerInputEvent): void => {
    if (isDisabled() || event.button !== 0) return
    const updateFrom = (e: PointerInputEvent) => {
      const frac = clamp(e.position.x / Math.max(1, e.size.width), 0, 1)
      const hue = frac >= 1 ? 359.9 : frac * 360
      commitHsva({ ...ctrl.hsva(), h: hue })
    }
    if (event.type === "down") {
      event.preventDefault()
      setDraggingHue(true)
      updateFrom(event)
    } else if (event.type === "move" && draggingHue()) {
      updateFrom(event)
    } else if (event.type === "up" || event.type === "cancel") {
      setDraggingHue(false)
    }
  }

  const handleAlphaPointer = (event: PointerInputEvent): void => {
    if (isDisabled() || event.button !== 0) return
    const updateFrom = (e: PointerInputEvent) => {
      const alpha = clamp(e.position.x / Math.max(1, e.size.width), 0, 1)
      commitHsva({ ...ctrl.hsva(), a: alpha })
    }
    if (event.type === "down") {
      event.preventDefault()
      setDraggingAlpha(true)
      updateFrom(event)
    } else if (event.type === "move" && draggingAlpha()) {
      updateFrom(event)
    } else if (event.type === "up" || event.type === "cancel") {
      setDraggingAlpha(false)
    }
  }

  const { labelCtx, labelGuard } = attachControlRegistration(
    props.controlRef ?? field?.controlHandle,
    {
      activate: () => { if (!isDisabled()) ctrl.togglePicker() },
      focus: () => ctrl.triggerFocus.focus(),
    },
  )

  const accessibleLabel = () =>
    props.ariaLabel ?? labelCtx?.label() ?? field?.label() ?? "Color picker"

  const triggerPress = usePressable({
    disabled: isDisabled,
    onPress: () => ctrl.togglePicker(),
    onKeyDown: ev => {
      if (ev.key === "Enter" || ev.key === " " || ev.key === "ArrowDown" || (ev.key === "Escape" && ctrl.open())) {
        ctrl.handleTriggerKeyDown(ev)
        return true
      }
      return undefined
    },
  })

  const swatchSize = () => (size() === "sm" ? 14 : size() === "lg" ? 20 : 16)

  return (
    <>
      <Row
        id={props.id}
        anchorRef={ctrl.triggerAnchor}
        focusRef={ctrl.triggerFocus}
        width={props.width}
        minWidth={props.minWidth}
        maxWidth={props.maxWidth}
        grow={props.grow}
        shrink={props.shrink}
        alignSelf={props.alignSelf}
        class={colorPickerTriggerVariants({
          size: size(),
          open: ctrl.open(),
          invalid: isInvalid(),
          disabled: isDisabled(),
          class: props.class,
        })}
        vars={props.vars}
        interact={[triggerPress, labelGuard]}
        accessibility={() => ({
          role: "combobox",
          label: accessibleLabel(),
          value: ctrl.hex(),
          expanded: ctrl.open(),
          disabled: isDisabled(),
          onPress: () => ctrl.togglePicker(),
          onExpand: expanded => (expanded ? ctrl.openPicker() : ctrl.closePicker(false)),
          onSetValue: next => {
            if (typeof next === "string") ctrl.setHex(next)
          },
        })}
      >
        <Rect
          width={swatchSize()}
          height={swatchSize()}
          shrink={0}
          accessibility={false}
          draw={(canvas, { width, height }) => {
            const cur = ctrl.hsva()
            const r = 4
            if (cur.a < 0.999) {
              const cell = 4
              canvas.fillRect(0, 0, width, height, CHECKER_LIGHT, r)
              for (let y = 0; y < height - 1; y += cell) {
                for (let x = 0; x < width - 1; x += cell) {
                  if (((x / cell + y / cell) & 1) === 1) {
                    canvas.fillRect(x, y, Math.min(cell, width - x), Math.min(cell, height - y), CHECKER_DARK, 0)
                  }
                }
              }
            }
            canvas.fillRect(0, 0, width, height, rawColor(fullHexRgba(cur)), r)
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.roundedRect(0.5, 0.5, width - 1, height - 1, r)
              vector.stroke(SWATCH_BORDER, { width: 1 })
            })
          }}
        />

        <Text
          text={ctrl.hex()}
          accessibility={false}
          grow={1}
          minWidth={0}
          overflow="ellipsis"
          maxLines={1}
          class={colorPickerValueVariants({
            size: size(),
            disabled: isDisabled(),
            class: props.class,
          })}
          vars={props.vars}
        />

        <Rect
          width={14}
          height={14}
          shrink={0}
          accessibility={false}
          draw={(canvas, { width, height }) => {
            const progress = canvas.animated(
              "chevron",
              ctrl.open() ? 1 : 0,
              resolveMotion(motionPresets.tactile, reduced()),
            )
            const cx = width / 2
            const cy = height / 2
            const halfW = 3.5
            const tipOffset = 2 - progress * 4
            const armOffset = -tipOffset
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.moveTo(cx - halfW, cy + armOffset)
              vector.lineTo(cx, cy + tipOffset)
              vector.lineTo(cx + halfW, cy + armOffset)
              vector.stroke(isDisabled() ? "disabledText" : "mutedText", {
                width: 1.5,
                cap: "round",
                join: "round",
              })
            })
          }}
        />
      </Row>

      <OverlayPanel
        open={ctrl.open()}
        anchor={ctrl.triggerAnchor}
        side="bottom"
        align="start"
        sideOffset={4}
        width={248}
        dismissOnBackdrop
        dismissOnBlur
        onDismiss={reason => ctrl.closePicker(reason === "escape")}
        onKeyDown={e => {
          if (e.key === "Escape") {
            e.preventDefault()
            ctrl.closePicker(true)
          }
        }}
        transition={anchoredOverlayTransition("bottom", 4, 130, 90)}
      >
        <Col
          class={colorPickerContentVariants()}
          accessibility={() => ({
            role: "dialog",
            label: accessibleLabel(),
          })}
        >
          {/* 1. 2D Saturation × Brightness Plane */}
          <Rect
            height={144}
            width="100%"
            cursor={draggingSv() ? "grabbing" : "pointer"}
            class="focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2"
            accessibility={() => ({
              role: "slider",
              label: "Saturation and brightness",
              value: Math.round(ctrl.hsva().s * 100),
              min: 0,
              max: 100,
            })}
            interact={pointerSessionInteract(handleSvPointer)}
            onKeyDown={e => {
              const cur = ctrl.hsva()
              const delta = e.shiftKey ? 0.1 : 0.02
              if (e.key === "ArrowLeft") { e.preventDefault(); commitHsva({ ...cur, s: cur.s - delta }) }
              else if (e.key === "ArrowRight") { e.preventDefault(); commitHsva({ ...cur, s: cur.s + delta }) }
              else if (e.key === "ArrowUp") { e.preventDefault(); commitHsva({ ...cur, v: cur.v + delta }) }
              else if (e.key === "ArrowDown") { e.preventDefault(); commitHsva({ ...cur, v: cur.v - delta }) }
            }}
            draw={(canvas, { width, height }) => {
              const cur = ctrl.hsva()
              const hueColor = rawColor(pureHueHex(cur.h))
              canvas.drawVector(0, 0, width, height, vector => {
                vector.beginPath()
                vector.roundedRect(0, 0, width, height, 6)
                vector.fill(hueColor)

                vector.beginPath()
                vector.roundedRect(0, 0, width, height, 6)
                vector.fill({
                  from: [0, 0],
                  to: [width, 0],
                  stops: [[0, WHITE], [1, WHITE_ZERO]],
                })

                vector.beginPath()
                vector.roundedRect(0, 0, width, height, 6)
                vector.fill({
                  from: [0, 0],
                  to: [0, height],
                  stops: [[0, BLACK_ZERO], [1, BLACK]],
                })

                vector.beginPath()
                vector.roundedRect(0.5, 0.5, width - 1, height - 1, 6)
                vector.stroke(SWATCH_BORDER, { width: 1 })
              })

              const tx = clamp(cur.s * width, 7, width - 7)
              const ty = clamp((1 - cur.v) * height, 7, height - 7)
              canvas.fillRect(tx - 7, ty - 7 + 1, 14, 14, THUMB_SHADOW, 7)
              canvas.fillRect(tx - 6.5, ty - 6.5, 13, 13, WHITE, 6.5)
              canvas.fillRect(tx - 4.5, ty - 4.5, 9, 9, rawColor(rgbOnlyHex(cur)), 4.5)
            }}
          />

          {/* 2. Hue Spectrum Slider */}
          <Rect
            height={14}
            width="100%"
            cursor={draggingHue() ? "grabbing" : "pointer"}
            class="rounded-full focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2"
            accessibility={() => ({
              role: "slider",
              label: "Hue",
              value: Math.round(ctrl.hsva().h),
              min: 0,
              max: 360,
              onAdjust: dir => commitHsva({ ...ctrl.hsva(), h: ctrl.hsva().h + dir * 5 }),
            })}
            interact={pointerSessionInteract(handleHuePointer)}
            onKeyDown={e => {
              const delta = e.shiftKey ? 15 : 3
              if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                e.preventDefault()
                commitHsva({ ...ctrl.hsva(), h: ctrl.hsva().h - delta })
              } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                e.preventDefault()
                commitHsva({ ...ctrl.hsva(), h: ctrl.hsva().h + delta })
              }
            }}
            draw={(canvas, { width, height }) => {
              const cur = ctrl.hsva()
              const r = height / 2
              canvas.drawVector(0, 0, width, height, vector => {
                vector.beginPath()
                vector.roundedRect(0, 0, width, height, r)
                vector.fill({
                  from: [0, 0],
                  to: [width, 0],
                  stops: [
                    [0, rawColor("#ff0000")],
                    [1 / 6, rawColor("#ffff00")],
                    [2 / 6, rawColor("#00ff00")],
                    [3 / 6, rawColor("#00ffff")],
                    [4 / 6, rawColor("#0000ff")],
                    [5 / 6, rawColor("#ff00ff")],
                    [1, rawColor("#ff0000")],
                  ],
                })
              })
              const tx = clamp((cur.h / 360) * width, r, width - r)
              canvas.fillRect(tx - 7, 0.5, 14, 14, THUMB_SHADOW, 7)
              canvas.fillRect(tx - 6.5, 0.5, 13, 13, WHITE, 6.5)
              canvas.fillRect(tx - 4.5, 2.5, 9, 9, rawColor(pureHueHex(cur.h)), 4.5)
            }}
          />

          {/* 3. Optional Alpha Slider */}
          <Show when={showAlpha()}>
            <Rect
              height={14}
              width="100%"
              cursor={draggingAlpha() ? "grabbing" : "pointer"}
              class="rounded-full focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2"
              accessibility={() => ({
                role: "slider",
                label: "Opacity",
                value: Math.round(ctrl.hsva().a * 100),
                min: 0,
                max: 100,
                onAdjust: dir => commitHsva({ ...ctrl.hsva(), a: ctrl.hsva().a + dir * 0.05 }),
              })}
              interact={pointerSessionInteract(handleAlphaPointer)}
              onKeyDown={e => {
                const delta = e.shiftKey ? 0.1 : 0.02
                if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                  e.preventDefault()
                  commitHsva({ ...ctrl.hsva(), a: ctrl.hsva().a - delta })
                } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                  e.preventDefault()
                  commitHsva({ ...ctrl.hsva(), a: ctrl.hsva().a + delta })
                }
              }}
              draw={(canvas, { width, height }) => {
                const cur = ctrl.hsva()
                const r = height / 2
                const baseHex = rgbOnlyHex(cur)
                canvas.fillRect(0, 0, width, height, CHECKER_LIGHT, r)
                const cell = 5
                for (let y = 2; y < height - 2; y += cell) {
                  for (let x = 4; x < width - 4; x += cell) {
                    if ((((x - 4) / cell + (y - 2) / cell) & 1) === 1) {
                      canvas.fillRect(x, y, Math.min(cell, width - 4 - x), Math.min(cell, height - 2 - y), CHECKER_DARK, 0)
                    }
                  }
                }
                canvas.drawVector(0, 0, width, height, vector => {
                  vector.beginPath()
                  vector.roundedRect(0, 0, width, height, r)
                  vector.fill({
                    from: [0, 0],
                    to: [width, 0],
                    stops: [
                      [0, rawColor(`${baseHex}00`)],
                      [1, rawColor(`${baseHex}ff`)],
                    ],
                  })
                })
                const tx = clamp(cur.a * width, r, width - r)
                canvas.fillRect(tx - 7, 0.5, 14, 14, THUMB_SHADOW, 7)
                canvas.fillRect(tx - 6.5, 0.5, 13, 13, WHITE, 6.5)
                canvas.fillRect(tx - 4.5, 2.5, 9, 9, rawColor(fullHexRgba(cur)), 4.5)
              }}
            />
          </Show>

          {/* 4. Hex input + optional alpha percentage */}
          <Row class="items-center gap-2">
            <Input
              ariaLabel="Hex color"
              size="sm"
              grow={1}
              value={hexDraft()}
              onChange={handleHexInput}
              onSubmit={() => setHexDraft(ctrl.hex())}
            />
            <Show when={showAlpha()}>
              <Text
                text={`${Math.round(ctrl.hsva().a * 100)}%`}
                class="text-xs font-mono tabular-nums text-muted-text"
              />
            </Show>
          </Row>

          {/* 5. Optional user-composed footer (e.g. preset swatches) */}
          <Show when={"children" in props}>
            {props.children}
          </Show>
        </Col>
      </OverlayPanel>
    </>
  )
}
