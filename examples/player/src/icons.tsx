/** @jsxImportSource @sunglint/ui */
import {
  Rect, createSignal, interact, rawColor,
  type AccessibilityProps, type Child, type DrawCanvas, type KeyInputEvent, type PaintColor,
  type PointerInputEvent, type Size, type VectorCanvas,
} from "@sunglint/ui"

export type QuickTimeGlyph =
  | "play"
  | "pause"
  | "replay"
  | "rewind"
  | "forward"
  | "prev"
  | "next"
  | "volumeHigh"
  | "volumeLow"
  | "volumeMuted"
  | "loop"
  | "fitContain"
  | "fitCover"
  | "playlist"
  | "folder"
  | "close"

function strokePolyline(
  vec: VectorCanvas,
  points: readonly (readonly [number, number])[],
  color: PaintColor,
  width: number,
): void {
  if (points.length < 2) return
  vec.beginPath()
  vec.moveTo(points[0]![0], points[0]![1])
  for (let i = 1; i < points.length; i++) {
    vec.lineTo(points[i]![0], points[i]![1])
  }
  vec.stroke(color, { width, cap: "round", join: "round" })
}

/** Draw crisp SF-Symbols-inspired vector media glyphs centered in `size`. */
export function drawQuickTimeGlyph(
  vec: VectorCanvas,
  size: Readonly<Size>,
  glyph: QuickTimeGlyph,
  color: PaintColor,
): void {
  const s = Math.min(size.width, size.height)
  const scale = s / 20
  vec.save()
  vec.translate((size.width - 20 * scale) / 2, (size.height - 20 * scale) / 2)
  vec.scale(scale, scale)

  switch (glyph) {
    case "play": {
      vec.beginPath()
      vec.moveTo(6.2, 4.3)
      vec.lineTo(15.8, 10.0)
      vec.lineTo(6.2, 15.7)
      vec.closePath()
      vec.fill(color)
      break
    }
    case "pause": {
      vec.beginPath()
      vec.roundedRect(5.2, 4.2, 3.3, 11.6, 1.3)
      vec.fill(color)
      vec.beginPath()
      vec.roundedRect(11.5, 4.2, 3.3, 11.6, 1.3)
      vec.fill(color)
      break
    }
    case "replay": {
      vec.beginPath()
      vec.arc(10, 10.4, 5.1, -Math.PI * 0.55, Math.PI * 1.15)
      vec.stroke(color, { width: 1.75, cap: "round", join: "round" })
      vec.beginPath()
      vec.moveTo(9.4, 2.7)
      vec.lineTo(13.0, 5.2)
      vec.lineTo(9.4, 7.7)
      vec.closePath()
      vec.fill(color)
      break
    }
    case "rewind": {
      vec.beginPath()
      vec.moveTo(9.8, 5.4)
      vec.lineTo(3.2, 10.0)
      vec.lineTo(9.8, 14.6)
      vec.closePath()
      vec.fill(color)
      vec.beginPath()
      vec.moveTo(16.6, 5.4)
      vec.lineTo(10.0, 10.0)
      vec.lineTo(16.6, 14.6)
      vec.closePath()
      vec.fill(color)
      break
    }
    case "forward": {
      vec.beginPath()
      vec.moveTo(3.4, 5.4)
      vec.lineTo(10.0, 10.0)
      vec.lineTo(3.4, 14.6)
      vec.closePath()
      vec.fill(color)
      vec.beginPath()
      vec.moveTo(10.2, 5.4)
      vec.lineTo(16.8, 10.0)
      vec.lineTo(10.2, 14.6)
      vec.closePath()
      vec.fill(color)
      break
    }
    case "prev": {
      vec.beginPath()
      vec.roundedRect(4.2, 5.4, 1.9, 9.2, 0.9)
      vec.fill(color)
      vec.beginPath()
      vec.moveTo(15.4, 5.4)
      vec.lineTo(7.4, 10.0)
      vec.lineTo(15.4, 14.6)
      vec.closePath()
      vec.fill(color)
      break
    }
    case "next": {
      vec.beginPath()
      vec.moveTo(4.6, 5.4)
      vec.lineTo(12.6, 10.0)
      vec.lineTo(4.6, 14.6)
      vec.closePath()
      vec.fill(color)
      vec.beginPath()
      vec.roundedRect(13.9, 5.4, 1.9, 9.2, 0.9)
      vec.fill(color)
      break
    }
    case "volumeHigh":
    case "volumeLow":
    case "volumeMuted": {
      vec.beginPath()
      vec.moveTo(2.8, 7.8)
      vec.lineTo(5.8, 7.8)
      vec.lineTo(9.6, 4.6)
      vec.lineTo(9.6, 15.4)
      vec.lineTo(5.8, 12.2)
      vec.lineTo(2.8, 12.2)
      vec.closePath()
      vec.fill(color)
      if (glyph === "volumeMuted") {
        strokePolyline(vec, [[12.6, 7.6], [17.2, 12.4]], color, 1.6)
        strokePolyline(vec, [[17.2, 7.6], [12.6, 12.4]], color, 1.6)
      } else {
        vec.beginPath()
        vec.arc(10.4, 10, 3.1, -Math.PI * 0.34, Math.PI * 0.34)
        vec.stroke(color, { width: 1.5, cap: "round" })
        if (glyph === "volumeHigh") {
          vec.beginPath()
          vec.arc(10.4, 10, 5.8, -Math.PI * 0.38, Math.PI * 0.38)
          vec.stroke(color, { width: 1.5, cap: "round" })
        }
      }
      break
    }
    case "loop": {
      strokePolyline(vec, [[4.5, 9.2], [4.5, 6.4], [14.2, 6.4]], color, 1.55)
      vec.beginPath()
      vec.moveTo(13.2, 4.3)
      vec.lineTo(16.2, 6.4)
      vec.lineTo(13.2, 8.5)
      vec.closePath()
      vec.fill(color)

      strokePolyline(vec, [[15.5, 10.8], [15.5, 13.6], [5.8, 13.6]], color, 1.55)
      vec.beginPath()
      vec.moveTo(6.8, 11.5)
      vec.lineTo(3.8, 13.6)
      vec.lineTo(6.8, 15.7)
      vec.closePath()
      vec.fill(color)
      break
    }
    case "fitContain": {
      vec.beginPath()
      vec.roundedRect(3.4, 4.8, 13.2, 10.4, 2.2)
      vec.stroke(color, { width: 1.4, join: "round" })
      vec.beginPath()
      vec.roundedRect(6.2, 7.2, 7.6, 5.6, 1.0)
      vec.fill(color)
      break
    }
    case "fitCover": {
      strokePolyline(vec, [[3.5, 7.6], [3.5, 4.5], [6.8, 4.5]], color, 1.6)
      strokePolyline(vec, [[13.2, 4.5], [16.5, 4.5], [16.5, 7.6]], color, 1.6)
      strokePolyline(vec, [[3.5, 12.4], [3.5, 15.5], [6.8, 15.5]], color, 1.6)
      strokePolyline(vec, [[13.2, 15.5], [16.5, 15.5], [16.5, 12.4]], color, 1.6)
      break
    }
    case "playlist": {
      vec.beginPath()
      vec.roundedRect(3.4, 5.0, 13.2, 1.6, 0.8)
      vec.fill(color)
      vec.beginPath()
      vec.roundedRect(3.4, 9.2, 13.2, 1.6, 0.8)
      vec.fill(color)
      vec.beginPath()
      vec.roundedRect(3.4, 13.4, 8.8, 1.6, 0.8)
      vec.fill(color)
      vec.beginPath()
      vec.moveTo(13.8, 12.0)
      vec.lineTo(17.2, 14.2)
      vec.lineTo(13.8, 16.4)
      vec.closePath()
      vec.fill(color)
      break
    }
    case "folder": {
      vec.beginPath()
      vec.moveTo(3.2, 5.8)
      vec.lineTo(7.6, 5.8)
      vec.lineTo(9.2, 7.4)
      vec.lineTo(16.8, 7.4)
      vec.lineTo(16.8, 14.8)
      vec.lineTo(3.2, 14.8)
      vec.closePath()
      vec.stroke(color, { width: 1.45, join: "round" })
      break
    }
    case "close": {
      strokePolyline(vec, [[6.2, 6.2], [13.8, 13.8]], color, 1.6)
      strokePolyline(vec, [[13.8, 6.2], [6.2, 13.8]], color, 1.6)
      break
    }
  }

  vec.restore()
}

/** Draw a refined macOS QuickTime silver-ring & blue-lens emblem for the light frosted empty stage. */
export function drawQuickTimeEmblem(canvas: DrawCanvas, size: Readonly<Size>): void {
  canvas.drawVector(0, 0, size.width, size.height, vec => {
    const cx = size.width / 2
    const cy = size.height / 2
    const r = Math.min(cx, cy) - 3

    // Soft ambient shadow ring
    vec.beginPath()
    vec.circle(cx, cy + 1.5, r + 1.5)
    vec.fill(rawColor("#0f172a14"))

    // Outer metallic silver bevel ring
    vec.beginPath()
    vec.circle(cx, cy, r)
    vec.fill({
      from: [cx, cy - r],
      to: [cx, cy + r],
      stops: [
        [0, rawColor("#ffffff")],
        [0.52, rawColor("#e2e8f0")],
        [1, rawColor("#94a3b8")],
      ],
    })
    vec.beginPath()
    vec.circle(cx, cy, r - 0.5)
    vec.stroke(rawColor("#0f172a20"), { width: 1 })

    // Inner luminous cobalt-cyan QuickTime lens
    const innerR = r * 0.76
    vec.beginPath()
    vec.circle(cx, cy, innerR)
    vec.fill({
      from: [cx, cy - innerR],
      to: [cx, cy + innerR],
      stops: [
        [0, rawColor("#38bdf8")],
        [0.52, rawColor("#0284c7")],
        [1, rawColor("#0c2444")],
      ],
    })

    // Subtle upper specular glass highlight
    vec.beginPath()
    vec.arc(cx, cy, innerR - 1.5, -Math.PI * 0.82, -Math.PI * 0.18)
    vec.stroke(rawColor("#ffffff66"), { width: 1.2, cap: "round" })

    // Optically centered luminous white play triangle
    const tri = innerR * 0.48
    vec.beginPath()
    vec.moveTo(cx - tri * 0.52, cy - tri * 0.86)
    vec.lineTo(cx + tri * 1.04, cy)
    vec.lineTo(cx - tri * 0.52, cy + tri * 0.86)
    vec.closePath()
    vec.fill(rawColor("#fffffff8"))
  })
}

export interface HudIconButtonProps {
  readonly glyph: () => QuickTimeGlyph
  readonly label: () => string
  readonly size?: number
  readonly glyphSize?: number
  readonly prominent?: boolean
  readonly active?: () => boolean
  readonly disabled?: () => boolean
  readonly onPress: () => void
}

/** Minimal macOS QuickTime HUD icon button tuned for light frosted white Liquid Glass. */
export function HudIconButton(props: HudIconButtonProps): Child {
  const box = props.size ?? 28
  const glyphBox = props.glyphSize ?? (props.prominent ? 20 : 15)
  const isDisabled = () => props.disabled?.() === true
  const isActive = () => props.active?.() === true

  const trigger = () => {
    if (!isDisabled()) props.onPress()
  }

  return (
    <Rect
      width={box}
      height={box}
      cursor={isDisabled() ? "default" : "pointer"}
      tabIndex={isDisabled() ? -1 : 0}
      style={{
        fill: props.prominent
          ? rawColor("#0f172a12")
          : isActive()
            ? rawColor("#007aff20")
            : rawColor("#00000000"),
        radius: box / 2,
        hover: isDisabled() ? undefined : {
          fill: props.prominent ? rawColor("#0f172a1e") : rawColor("#0f172a12"),
        },
        pressed: isDisabled() ? undefined : {
          fill: props.prominent ? rawColor("#0f172a2a") : rawColor("#0f172a1e"),
        },
      }}
      accessibility={(): AccessibilityProps => ({
        role: "button",
        label: props.label(),
        disabled: isDisabled(),
        onPress: trigger,
      })}
      onClick={trigger}
      onKeyDown={(event: KeyInputEvent) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          trigger()
        }
      }}
      draw={(canvas, size) => {
        const color = isDisabled()
          ? rawColor("#11131840")
          : isActive()
            ? rawColor("#007aff")
            : rawColor("#111318e8")
        const ox = (size.width - glyphBox) / 2
        const oy = (size.height - glyphBox) / 2
        canvas.drawVector(ox, oy, glyphBox, glyphBox, vec => {
          drawQuickTimeGlyph(vec, { width: glyphBox, height: glyphBox }, props.glyph(), color)
        })
      }}
    />
  )
}

export interface QuickTimeScrubberProps {
  readonly ariaLabel: string
  readonly min?: number
  readonly max: () => number
  readonly value: () => number
  readonly step?: number
  readonly disabled?: () => boolean
  readonly width?: number | `${number}%`
  readonly grow?: number
  readonly compact?: boolean
  readonly onChange: (value: number) => void
  readonly onCommit?: (value: number) => void
}

/** Sleek macOS QuickTime timeline / volume scrubber tuned for light frosted white Liquid Glass. */
export function QuickTimeScrubber(props: QuickTimeScrubberProps): Child {
  const [hovered, setHovered] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  const min = props.min ?? 0
  const step = props.step ?? 0.1
  const compact = props.compact === true
  const inset = compact ? 5 : 6

  const clampValue = (raw: number): number => {
    const hi = Math.max(min, props.max())
    if (hi <= min) return min
    const clamped = Math.max(min, Math.min(hi, raw))
    return step > 0 ? Math.max(min, Math.min(hi, Math.round((clamped - min) / step) * step + min)) : clamped
  }

  const valueFromPointer = (x: number, width: number): number => {
    const trackWidth = Math.max(1, width - inset * 2)
    const ratio = Math.max(0, Math.min(1, (x - inset) / trackWidth))
    const hi = Math.max(min, props.max())
    return clampValue(min + ratio * (hi - min))
  }

  const isDisabled = () => props.disabled?.() === true

  return (
    <Rect
      width={props.width}
      grow={props.grow}
      height={compact ? 18 : 20}
      cursor={isDisabled() ? "default" : "pointer"}
      tabIndex={isDisabled() ? -1 : 0}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      interact={interact(target => target.on("pointerdown", down => {
        if (isDisabled() || down.button !== 0) return
        down.preventDefault()
        setDragging(true)
        props.onChange(valueFromPointer(down.position.x, down.size.width))
        const offMove = target.on("pointermove", mv => {
          if (dragging()) props.onChange(valueFromPointer(mv.position.x, mv.size.width))
        })
        const finish = (ev: PointerInputEvent) => {
          offMove()
          offUp()
          offCancel()
          if (dragging()) {
            setDragging(false)
            const finalValue = valueFromPointer(ev.position.x, ev.size.width)
            props.onChange(finalValue)
            props.onCommit?.(finalValue)
          }
        }
        const offUp = target.on("pointerup", finish)
        const offCancel = target.on("pointercancel", finish)
      }))}
      onKeyDown={(event: KeyInputEvent) => {
        if (isDisabled()) return
        const span = Math.max(step, (props.max() - min) * 0.05)
        if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
          event.preventDefault()
          const next = clampValue(props.value() - span)
          props.onChange(next)
          props.onCommit?.(next)
        } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
          event.preventDefault()
          const next = clampValue(props.value() + span)
          props.onChange(next)
          props.onCommit?.(next)
        }
      }}
      accessibility={(): AccessibilityProps => ({
        role: "slider",
        label: props.ariaLabel,
        min,
        max: Math.max(min, props.max()),
        step,
        value: Number(props.value().toFixed(2)),
        disabled: isDisabled(),
        onAdjust: dir => {
          if (isDisabled()) return
          const span = Math.max(step, (props.max() - min) * 0.05)
          const next = clampValue(props.value() + dir * span)
          props.onChange(next)
          props.onCommit?.(next)
        },
      })}
      draw={(canvas, size) => {
        const disabled = isDisabled()
        const active = hovered() || dragging()
        const hi = Math.max(min, props.max())
        const ratio = hi > min ? Math.max(0, Math.min(1, (props.value() - min) / (hi - min))) : 0
        const trackW = Math.max(2, size.width - inset * 2)
        const trackH = compact ? (active ? 4 : 3) : (active ? 5 : 3.5)
        const cy = size.height / 2
        const trackY = cy - trackH / 2
        const fillW = trackW * ratio

        // Background groove
        canvas.fillRect(inset, trackY, trackW, trackH, disabled ? rawColor("#11131814") : rawColor("#11131824"), trackH / 2)

        // Progress fill
        if (fillW > 0.5) {
          canvas.fillRect(inset, trackY, fillW, trackH, disabled ? rawColor("#11131838") : rawColor("#111318dc"), trackH / 2)
        }

        // QuickTime playhead / circular white thumb with crisp edge shadow
        if (!disabled) {
          const thumbX = inset + fillW
          if (compact || active) {
            const r = compact ? (active ? 5.2 : 4.2) : (dragging() ? 5.8 : 5.0)
            canvas.fillRect(thumbX - r - 0.9, cy - r - 0.9, (r + 0.9) * 2, (r + 0.9) * 2, rawColor("#0f172a32"), r + 0.9)
            canvas.fillRect(thumbX - r, cy - r, r * 2, r * 2, rawColor("#ffffff"), r)
          } else {
            canvas.fillRect(thumbX - 1.5, cy - 5, 3, 10, rawColor("#111318e0"), 1.5)
          }
        }
      }}
    />
  )
}
