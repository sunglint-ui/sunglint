/** @jsxImportSource @sunglint/ui */
import {
  Rect, createSignal, interact, splitProps,
  type AccessibilityProps, type Child, type FocusConnection, type HoverInputEvent,
  type InteractSubscriber, type KeyInputEvent, type PointerCursor, type PointerInputEvent,
  type RectProps, type Size,
} from "@sunglint/ui"
import { useFieldContext } from "../field"
import {
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"
import { attachControlRegistration, type ControlHandle } from "./label"

export type MaybeAccessor<T> = T | (() => T)

function read<T>(source: MaybeAccessor<T>): T {
  return typeof source === "function" ? (source as () => T)() : source
}

function clampSlider(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function decimalsOf(step: number): number {
  if (!Number.isFinite(step) || Math.floor(step) === step) return 0
  const text = step.toString()
  const dot = text.indexOf(".")
  return dot === -1 ? 0 : text.length - dot - 1
}

function snapSliderValue(raw: number, min: number, max: number, step: number): number {
  const clamped = clampSlider(raw, min, max)
  if (!Number.isFinite(step) || step <= 0) return clamped
  const count = Math.round((clamped - min) / step)
  const snapped = clampSlider(min + count * step, min, max)
  const precision = Math.max(decimalsOf(step), decimalsOf(min))
  return precision > 0 ? Number(snapped.toFixed(precision)) : Math.round(snapped)
}

export interface UseSliderOptions {
  readonly value: MaybeAccessor<number | readonly [number, number]>
  readonly onChange?: (value: number | [number, number]) => void
  readonly onCommit?: (value: number | [number, number]) => void
  readonly min?: MaybeAccessor<number>
  readonly max?: MaybeAccessor<number>
  readonly step?: MaybeAccessor<number>
  readonly orientation?: MaybeAccessor<"horizontal" | "vertical">
  readonly disabled?: MaybeAccessor<boolean>
  readonly ariaLabel?: MaybeAccessor<string | undefined>
  readonly thumbLabels?: readonly [string, string]
  readonly minStepsBetweenThumbs?: number
  /** Visual track end inset in CSS px (defaults to `12`). */
  readonly inset?: number
  /** Visual thumb hit radius in CSS px (defaults to `8`). */
  readonly thumbRadius?: number
}

export interface SliderController {
  readonly values: () => readonly [number] | readonly [number, number]
  readonly fractions: () => readonly number[]
  readonly activeStart: () => number
  readonly activeEnd: () => number
  readonly draggingThumb: () => -1 | 0 | 1
  readonly hoveredThumb: () => -1 | 0 | 1
  readonly focusedThumb: () => 0 | 1
  readonly focused: () => boolean
  readonly keyboardFocus: () => boolean
  readonly hovered: () => boolean
  readonly disabled: () => boolean
  readonly vertical: () => boolean
  readonly min: () => number
  readonly max: () => number
  readonly step: () => number
  readonly focus: () => boolean
  readonly thumbCenter: (fraction: number, size: Readonly<Size>) => { x: number; y: number }
  readonly valueFromPoint: (x: number, y: number, size: Readonly<Size>) => number
  readonly accessibility: (size: Readonly<Size>) => AccessibilityProps | AccessibilityProps[]
  readonly cursor: () => PointerCursor
  readonly connect: NonNullable<RectProps["connect"]>
  readonly interact: InteractSubscriber
}

/**
 * Headless single & dual-thumb slider behavior, geometry, focus, and accessibility controller.
 * Shared by `<Primitive.Slider>` and styled `<Slider>`.
 */
export function useSlider(options: UseSliderOptions): SliderController {
  const inset = options.inset ?? 12
  const thumbRadius = options.thumbRadius ?? 8

  const [focused, setFocused] = createSignal(false)
  const [keyboardFocus, setKeyboardFocus] = createSignal(false)
  const [focusedThumb, setFocusedThumb] = createSignal<0 | 1>(0)
  const [draggingThumb, setDraggingThumb] = createSignal<-1 | 0 | 1>(-1)
  const [hoveredThumb, setHoveredThumb] = createSignal<-1 | 0 | 1>(-1)
  const [hovered, setHovered] = createSignal(false)
  let focusConn: FocusConnection | undefined

  const min = () => (options.min !== undefined ? read(options.min) : 0)
  const max = () => {
    const hi = options.max !== undefined ? read(options.max) : 100
    const lo = min()
    return hi > lo ? hi : lo + 1
  }
  const step = () => {
    const s = options.step !== undefined ? read(options.step) : 1
    return Number.isFinite(s) && s > 0 ? s : 1
  }
  const isVertical = () => (options.orientation !== undefined ? read(options.orientation) : "horizontal") === "vertical"
  const isDisabled = () => Boolean(read(options.disabled))
  const currentValue = () => read(options.value)
  const isRange = () => Array.isArray(currentValue())

  const readThumbs = (): readonly [number] | readonly [number, number] => {
    const lo = min()
    const hi = max()
    const raw = currentValue()
    if (Array.isArray(raw)) {
      const a = clampSlider(raw[0], lo, hi)
      const b = clampSlider(raw[1], a, hi)
      return [a, b] as const
    }
    return [clampSlider(raw as number, lo, hi)] as const
  }

  const fractionOf = (value: number): number => {
    const span = max() - min()
    return span > 0 ? clampSlider((value - min()) / span, 0, 1) : 0
  }

  const thumbCenter = (fraction: number, size: Readonly<Size>): { x: number; y: number } => {
    if (isVertical()) {
      const usable = Math.max(1, size.height - inset * 2)
      return { x: size.width / 2, y: inset + (1 - fraction) * usable }
    }
    const usable = Math.max(1, size.width - inset * 2)
    return { x: inset + fraction * usable, y: size.height / 2 }
  }

  const valueFromPoint = (x: number, y: number, size: Readonly<Size>): number => {
    let fraction: number
    if (isVertical()) {
      const usable = Math.max(1, size.height - inset * 2)
      fraction = clampSlider(1 - (y - inset) / usable, 0, 1)
    } else {
      const usable = Math.max(1, size.width - inset * 2)
      fraction = clampSlider((x - inset) / usable, 0, 1)
    }
    return snapSliderValue(min() + fraction * (max() - min()), min(), max(), step())
  }

  const emitThumbValue = (thumbIndex: 0 | 1, rawNext: number, commit = false): void => {
    if (isDisabled()) return
    const lo = min()
    const hi = max()
    const st = step()
    if (isRange()) {
      const [curMin, curMax] = readThumbs() as readonly [number, number]
      const minGap = Math.max(0, options.minStepsBetweenThumbs ?? 0) * st
      let nextMin = curMin
      let nextMax = curMax
      if (thumbIndex === 0) {
        nextMin = snapSliderValue(clampSlider(rawNext, lo, Math.max(lo, curMax - minGap)), lo, hi, st)
        if (nextMin > curMax - minGap) nextMin = clampSlider(curMax - minGap, lo, hi)
      } else {
        nextMax = snapSliderValue(clampSlider(rawNext, Math.min(hi, curMin + minGap), hi), lo, hi, st)
        if (nextMax < curMin + minGap) nextMax = clampSlider(curMin + minGap, lo, hi)
      }
      if (nextMin !== curMin || nextMax !== curMax) {
        options.onChange?.([nextMin, nextMax])
      }
      if (commit) options.onCommit?.([nextMin, nextMax])
      return
    }
    const current = (readThumbs() as readonly [number])[0]
    const next = snapSliderValue(rawNext, lo, hi, st)
    if (next !== current) {
      options.onChange?.(next)
    }
    if (commit) options.onCommit?.(next)
  }

  const pickThumb = (rawValue: number): 0 | 1 => {
    if (!isRange()) return 0
    const [a, b] = readThumbs() as readonly [number, number]
    const da = Math.abs(rawValue - a)
    const db = Math.abs(rawValue - b)
    if (da < db) return 0
    if (db < da) return 1
    return rawValue >= b ? 1 : 0
  }

  const onPointer = (event: PointerInputEvent): void => {
    if (isDisabled()) {
      setDraggingThumb(-1)
      return
    }
    if (event.button !== 0 && event.type === "down") return
    if (event.type === "down") {
      event.preventDefault()
      setKeyboardFocus(false)
      focusConn?.focus("pointer")
      const raw = valueFromPoint(event.position.x, event.position.y, event.size)
      const thumb = pickThumb(raw)
      setFocusedThumb(thumb)
      setDraggingThumb(thumb)
      emitThumbValue(thumb, raw, false)
    } else if (event.type === "move") {
      const thumb = draggingThumb()
      if (thumb === -1) return
      const raw = valueFromPoint(event.position.x, event.position.y, event.size)
      emitThumbValue(thumb, raw, false)
    } else if (event.type === "up" || event.type === "cancel") {
      const thumb = draggingThumb()
      if (thumb === -1) return
      setDraggingThumb(-1)
      if (event.type === "up") {
        const thumbs = readThumbs()
        options.onCommit?.(thumbs.length === 2 ? [thumbs[0], thumbs[1]] : thumbs[0])
      }
    }
  }

  const onKeyDown = (event: KeyInputEvent): void => {
    if (isDisabled()) return
    setKeyboardFocus(true)
    const thumb: 0 | 1 = isRange() ? focusedThumb() : 0
    const thumbs = readThumbs()
    const current = thumbs[thumb] ?? thumbs[0]
    const st = step()
    const bigStep = st * 10
    const delta = event.shiftKey ? bigStep : st

    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault()
      emitThumbValue(thumb, current + delta, true)
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault()
      emitThumbValue(thumb, current - delta, true)
    } else if (event.key === "PageUp") {
      event.preventDefault()
      emitThumbValue(thumb, current + bigStep, true)
    } else if (event.key === "PageDown") {
      event.preventDefault()
      emitThumbValue(thumb, current - bigStep, true)
    } else if (event.key === "Home") {
      event.preventDefault()
      emitThumbValue(thumb, min(), true)
    } else if (event.key === "End") {
      event.preventDefault()
      emitThumbValue(thumb, max(), true)
    }
  }

  const accessibility = (size: Readonly<Size>): AccessibilityProps | AccessibilityProps[] => {
    const lo = min()
    const hi = max()
    const st = step()
    const disabled = isDisabled()
    const thumbs = readThumbs()
    const labelBase = options.ariaLabel !== undefined ? read(options.ariaLabel) : undefined
    if (thumbs.length === 2) {
      const labels = options.thumbLabels ?? [
        labelBase ? `${labelBase} minimum` : "Minimum",
        labelBase ? `${labelBase} maximum` : "Maximum",
      ]
      return [0, 1].map((idx): AccessibilityProps => {
        const thumb = idx as 0 | 1
        const center = thumbCenter(fractionOf(thumbs[thumb]), size)
        return {
          key: thumb === 0 ? "min" : "max",
          role: "slider",
          label: labels[thumb],
          value: thumbs[thumb],
          min: lo,
          max: hi,
          step: st,
          disabled,
          bounds: { x: center.x - thumbRadius, y: center.y - thumbRadius, width: thumbRadius * 2, height: thumbRadius * 2 },
          onAdjust: direction => emitThumbValue(thumb, thumbs[thumb] + direction * st, true),
          onSetValue: next => { if (typeof next === "number") emitThumbValue(thumb, next, true) },
        }
      })
    }
    return {
      role: "slider",
      label: labelBase ?? "Slider",
      value: thumbs[0],
      min: lo,
      max: hi,
      step: st,
      disabled,
      onAdjust: direction => emitThumbValue(0, thumbs[0] + direction * st, true),
      onSetValue: next => { if (typeof next === "number") emitThumbValue(0, next, true) },
    }
  }

  const fractions = () => readThumbs().map(fractionOf)

  const updateHoverThumb = (event: Pick<HoverInputEvent, "position" | "size">): void => {
    setHovered(true)
    if (isDisabled()) {
      setHoveredThumb(-1)
      return
    }
    const thumbs = readThumbs()
    let closest: -1 | 0 | 1 = -1
    let bestDist = 18
    for (let i = 0; i < thumbs.length; i++) {
      const c = thumbCenter(fractionOf(thumbs[i]), event.size)
      const d = Math.hypot(event.position.x - c.x, event.position.y - c.y)
      if (d < bestDist) {
        bestDist = d
        closest = i as 0 | 1
      }
    }
    setHoveredThumb(closest)
  }

  const sliderInteract = interact((target) => {
    let dragSessionCleanup: (() => void) | undefined
    const clearDragSession = () => {
      if (dragSessionCleanup) {
        const fn = dragSessionCleanup
        dragSessionCleanup = undefined
        fn()
      }
    }
    return [
      () => clearDragSession(),
      target.on("pointerenter", (ev) => updateHoverThumb(ev)),
      target.on("pointerleave", () => {
        setHovered(false)
        setHoveredThumb(-1)
      }),
      target.on("pointermove", (ev) => {
        if (ev.buttons === 0) updateHoverThumb(ev)
      }),
      target.on("pointerdown", (down) => {
        if (down.button !== 0) return
        clearDragSession()
        onPointer(down)
        const offMove = target.on("pointermove", (mv) => onPointer(mv))
        const offUp = target.on("pointerup", (up) => {
          clearDragSession()
          onPointer(up)
        })
        const offCancel = target.on("pointercancel", (cn) => {
          clearDragSession()
          onPointer(cn)
        })
        dragSessionCleanup = () => {
          offMove()
          offUp()
          offCancel()
        }
      }),
    ]
  })

  const connect: NonNullable<RectProps["connect"]> = (host) => {
    focusConn = host.registerFocus({
      setFocused(active, _blurredSurface, reverseTab) {
        setFocused(active)
        if (active && reverseTab !== undefined) {
          setKeyboardFocus(true)
          if (isRange()) setFocusedThumb(reverseTab ? 1 : 0)
        }
        if (!active) setKeyboardFocus(false)
      },
      onTab(reverse) {
        if (!isRange()) return false
        if (!reverse && focusedThumb() === 0) {
          setKeyboardFocus(true)
          setFocusedThumb(1)
          return true
        }
        if (reverse && focusedThumb() === 1) {
          setKeyboardFocus(true)
          setFocusedThumb(0)
          return true
        }
        return false
      },
      onKeyDown,
    })
    return {
      dispose() {
        focusConn?.dispose()
        focusConn = undefined
      },
    }
  }

  return {
    values: readThumbs,
    fractions,
    activeStart: () => {
      const fracs = fractions()
      return fracs.length === 2 ? fracs[0] : 0
    },
    activeEnd: () => {
      const fracs = fractions()
      return fracs.length === 2 ? fracs[1] : fracs[0]
    },
    draggingThumb,
    hoveredThumb,
    focusedThumb,
    focused,
    keyboardFocus,
    hovered,
    disabled: isDisabled,
    vertical: isVertical,
    min,
    max,
    step,
    focus: () => {
      if (!focusConn) return false
      focusConn.focus("keyboard")
      return true
    },
    thumbCenter,
    valueFromPoint,
    accessibility,
    cursor: () => (isDisabled() ? "default" : draggingThumb() !== -1 ? "grabbing" : "pointer"),
    connect,
    interact: sliderInteract,
  }
}

export interface PrimitiveSliderRenderState {
  readonly values: readonly [number] | readonly [number, number]
  readonly fractions: readonly number[]
  readonly activeStart: number
  readonly activeEnd: number
  readonly draggingThumb: -1 | 0 | 1
  readonly hoveredThumb: -1 | 0 | 1
  readonly focusedThumb: 0 | 1
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly hovered: boolean
  readonly disabled: boolean
  readonly vertical: boolean
  readonly thumbCenter: (fraction: number, size: Readonly<Size>) => { x: number; y: number }
}

export interface PrimitiveSliderOwnProps {
  readonly value: number | readonly [number, number]
  readonly onChange?: (value: number | [number, number]) => void
  readonly onCommit?: (value: number | [number, number]) => void
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly orientation?: "horizontal" | "vertical"
  readonly disabled?: boolean
  readonly ariaLabel?: string
  readonly thumbLabels?: readonly [string, string]
  readonly minStepsBetweenThumbs?: number
  readonly inset?: number
  readonly thumbRadius?: number
  readonly controlRef?: ControlHandle
}

export type PrimitiveSliderProps<As extends InteractiveHostComponent = typeof Rect> =
  PolymorphicPrimitiveProps<PrimitiveSliderOwnProps, As, PrimitiveSliderRenderState>

/**
 * Headless single & dual-thumb slider primitive (`role="slider"`).
 * Renders directly as `as` (defaults to `Rect`) with full drag, keyboard, and multi-thumb ARIA support.
 */
export function PrimitiveSlider<As extends InteractiveHostComponent = typeof Rect>(
  props: PrimitiveSliderProps<As>,
): Child {
  const field = useFieldContext()
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "onChange", "onCommit", "min", "max", "step", "orientation", "disabled",
    "ariaLabel", "thumbLabels", "minStepsBetweenThumbs", "inset", "thumbRadius", "controlRef", "children",
  ])

  const slider = useSlider({
    value: () => own.value as number | readonly [number, number],
    onChange: (next) => (own.onChange as ((v: number | [number, number]) => void) | undefined)?.(next),
    onCommit: (next) => (own.onCommit as ((v: number | [number, number]) => void) | undefined)?.(next),
    min: () => (own.min as number | undefined) ?? 0,
    max: () => (own.max as number | undefined) ?? 100,
    step: () => (own.step as number | undefined) ?? 1,
    orientation: () => (own.orientation as "horizontal" | "vertical" | undefined) ?? "horizontal",
    disabled: () => Boolean(own.disabled || field?.disabled()),
    ariaLabel: () => (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? field?.label(),
    thumbLabels: own.thumbLabels as readonly [string, string] | undefined,
    minStepsBetweenThumbs: own.minStepsBetweenThumbs as number | undefined,
    inset: own.inset as number | undefined,
    thumbRadius: own.thumbRadius as number | undefined,
  })

  const { labelCtx, labelGuard } = attachControlRegistration(own.controlRef as ControlHandle | undefined, {
    focus: () => slider.focus(),
  })

  const renderState: PrimitiveSliderRenderState = {
    get values() { return slider.values() },
    get fractions() { return slider.fractions() },
    get activeStart() { return slider.activeStart() },
    get activeEnd() { return slider.activeEnd() },
    get draggingThumb() { return slider.draggingThumb() },
    get hoveredThumb() { return slider.hoveredThumb() },
    get focusedThumb() { return slider.focusedThumb() },
    get focused() { return slider.focused() },
    get focusVisible() { return slider.focused() && slider.keyboardFocus() },
    get hovered() { return slider.hovered() },
    get disabled() { return slider.disabled() },
    get vertical() { return slider.vertical() },
    thumbCenter: slider.thumbCenter,
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Rect,
    rest,
    [slider.interact, labelGuard],
    () => own.children,
    renderState,
    {
      ...(rest.accessibility === undefined ? { accessibility: slider.accessibility } : {}),
      get cursor(): PointerCursor {
        return (rest.cursor as PointerCursor | undefined) ?? slider.cursor()
      },
      ...(rest.connect === undefined ? { connect: slider.connect } : {}),
    },
  )
}
