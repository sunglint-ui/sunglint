/** @jsxImportSource @sunglint/ui */
import {
  Rect, createContext, drawIconNodes, drawVectorSvg, useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps, type ImageFit,
  type PaintColor, type Size, type StyleVars, type VectorCanvas, type VectorIconNode, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { resolveClassProps } from "@sunglint/tailwind"

export type { VectorIconNode }

/** Lucide `IconNode` array tuple (`[tag, attrs][]`). */
export type LucideIconNode = readonly VectorIconNode[]

/** Iconify-compatible icon metadata object (`@iconify-json/*`). */
export interface IconifyIconData {
  readonly body: string
  readonly width?: number
  readonly height?: number
  readonly left?: number
  readonly top?: number
}

/** Custom vector drawing callback adapter for `<Icon>`. */
export type IconDrawFn = (vector: VectorCanvas, size: Readonly<Size>, color: PaintColor) => void

/** Any icon source accepted by `<Icon>` and icon-enabled components. */
export type IconSource = LucideIconNode | IconifyIconData | string | IconDrawFn

export type IconPresetSize = "xs" | "sm" | "md" | "lg" | "xl"
export type IconSize = IconPresetSize | number

export interface IconContextValue {
  readonly color?: () => PaintColor
  readonly size?: () => IconSize
  readonly strokeWidth?: () => number
  readonly disabled?: () => boolean
}

/** Parent control context supplying default foreground color, size, and disabled state to nested `<Icon>`s. */
export const IconContext = createContext<IconContextValue | undefined>(undefined)

/** Read the nearest enclosing `IconContext`, if any. */
export function useIconContext(): IconContextValue | undefined {
  return useContext(IconContext)
}

/** Reusable `<Icon>` size variants compiled at build time via `cva`. */
export const iconVariants = cva("", {
  variants: {
    size: {
      xs: "size-3",
      sm: "size-3.5",
      md: "size-4",
      lg: "size-5",
      xl: "size-6",
    },
  },
  defaultVariants: {
    size: "md",
  },
})

const iconBoxBaseVariants = cva("")

/** Type guard for Lucide-compatible declarative `IconNode` arrays. */
export function isIconNode(value: unknown): value is LucideIconNode {
  if (!Array.isArray(value) || value.length === 0) return false
  const first = value[0]
  return Array.isArray(first) && typeof first[0] === "string" && typeof first[1] === "object" && first[1] !== null
}

/** Type guard for Iconify JSON icon objects (`{ body, width?, height? }`). */
export function isIconifyIcon(value: unknown): value is IconifyIconData {
  return typeof value === "object" && value !== null && "body" in value && typeof (value as IconifyIconData).body === "string"
}

/** Type guard matching any valid `IconSource` (Lucide `IconNode`, Iconify data, SVG string, or draw callback). */
export function isIconSource(value: unknown): value is IconSource {
  return isIconNode(value) || isIconifyIcon(value) || typeof value === "string" || typeof value === "function"
}

/** Convert an Iconify `{ body, width, height, left, top }` record into self-contained `<svg>` markup. */
export function iconifyToSvg(data: IconifyIconData): string {
  const left = data.left ?? 0
  const top = data.top ?? 0
  const width = data.width ?? 24
  const height = data.height ?? 24
  return `<svg viewBox="${left} ${top} ${width} ${height}">${data.body}</svg>`
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** Normalize full `<svg>` markup, inner SVG elements, or a bare SVG path `d` string into `<svg>` markup. */
export function normalizeSvgMarkup(raw: string): string {
  const trimmed = raw.trim()
  if (/^<svg[\s>]/i.test(trimmed)) return trimmed
  if (trimmed.startsWith("<")) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${trimmed}</svg>`
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${escapeXmlAttr(trimmed)}"/></svg>`
}

function readClassTextColor(cls: ClassValue | undefined): PaintColor | undefined {
  if (!cls) return undefined
  const textProps = resolveClassProps(cls, "text")
  return typeof textProps.color === "string" && textProps.color.length > 0
    ? (textProps.color as PaintColor)
    : undefined
}

export interface IconProps {
  id?: ViewId
  /** Icon source: Lucide `IconNode`, Iconify `{ body, ... }`, inline SVG string, or custom `VectorCanvas` callback. */
  icon: IconSource
  /** Size preset (`"xs"`: 12px, `"sm"`: 14px, `"md"`: 16px, `"lg"`: 20px, `"xl"`: 24px) or explicit pixel size. */
  size?: IconSize
  /** Explicit theme `PaintColor` (overrides `class` text color and parent `IconContext`). */
  color?: PaintColor
  /** Stroke width in icon viewBox units (or visual px when `absoluteStrokeWidth` is true). Defaults to `2` for Lucide nodes. */
  strokeWidth?: number
  /** Keep visual stroke width constant regardless of icon size. */
  absoluteStrokeWidth?: boolean
  /** Explicit viewBox `[minX, minY, width, height]` when rendering `IconNode` arrays. Defaults to `[0, 0, 24, 24]`. */
  viewBox?: readonly [number, number, number, number]
  /** How the icon fits its box (`"contain" | "cover" | "fill"`). Defaults to `"contain"`. */
  fit?: ImageFit
  lineCap?: "butt" | "round" | "square"
  lineJoin?: "miter" | "round" | "bevel"
  /** Dim color to `disabledText` when no explicit `color` or `class` text color is provided. */
  disabled?: boolean
  /** Accessible image label; omit for decorative icons inside labeled controls. */
  ariaLabel?: string
  /** Compile-time Tailwind classes for size (`size-5`), color (`text-accent`), opacity, or spacing. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  alignSelf?: ContainerProps["alignSelf"]
  shrink?: ContainerProps["shrink"]
}

/**
 * Vector-first GPU `<Icon>` primitive with adapters for Lucide `IconNode`s, Iconify objects, inline SVG markup,
 * and custom `VectorCanvas` draw functions. Automatically inherits color/size from enclosing controls via `IconContext`.
 */
export function Icon(props: IconProps): Child {
  const ctx = useIconContext()
  const resolvedSize = (): IconSize => props.size ?? ctx?.size?.() ?? "md"
  const isDisabled = (): boolean => Boolean(props.disabled ?? ctx?.disabled?.())

  const resolvedColor = (): PaintColor => {
    if (props.color !== undefined) return props.color
    const classColor = readClassTextColor(props.class)
    if (classColor !== undefined) return classColor
    if (props.disabled) return "disabledText"
    const ctxColor = ctx?.color?.()
    if (ctxColor !== undefined) return ctxColor
    return isDisabled() ? "disabledText" : "text"
  }

  const resolvedClass = (): ClassValue => {
    const sz = resolvedSize()
    return typeof sz === "number"
      ? iconBoxBaseVariants({ class: props.class })
      : iconVariants({ size: sz, class: props.class })
  }

  const resolvedWidth = (): number | undefined => {
    const sz = resolvedSize()
    return typeof sz === "number" ? sz : undefined
  }

  const resolvedStrokeWidth = (): number | undefined => props.strokeWidth ?? ctx?.strokeWidth?.()

  return (
    <Rect
      id={props.id}
      alignSelf={props.alignSelf}
      shrink={props.shrink ?? 0}
      width={resolvedWidth()}
      height={resolvedWidth()}
      class={resolvedClass()}
      vars={props.vars}
      pointerEvents="none"
      accessibility={() => (props.ariaLabel ? { role: "img", label: props.ariaLabel } : false)}
      draw={(canvas, box) => {
        const src = props.icon
        if (!src || box.width <= 0 || box.height <= 0) return
        const color = resolvedColor()
        const fit = props.fit ?? "contain"

        if (isIconNode(src)) {
          canvas.drawVector(0, 0, box.width, box.height, vec => {
            drawIconNodes(vec, box.width, box.height, src, {
              color,
              resolveColor: canvas.resolveColor,
              viewBox: props.viewBox,
              fit,
              strokeWidth: resolvedStrokeWidth() ?? 2,
              absoluteStrokeWidth: props.absoluteStrokeWidth,
              lineCap: props.lineCap,
              lineJoin: props.lineJoin,
            })
          })
          return
        }

        if (typeof src === "function") {
          canvas.drawVector(0, 0, box.width, box.height, vec => {
            src(vec, box, color)
          })
          return
        }

        const markup = isIconifyIcon(src) ? iconifyToSvg(src) : normalizeSvgMarkup(src)
        let drewVector = false
        canvas.drawVector(0, 0, box.width, box.height, vec => {
          drewVector = drawVectorSvg(vec, box.width, box.height, markup, {
            color,
            resolveColor: canvas.resolveColor,
            fit,
            strokeWidth: resolvedStrokeWidth(),
            absoluteStrokeWidth: props.absoluteStrokeWidth,
          })
        })
        if (!drewVector) {
          canvas.drawSvg(markup, 0, 0, box.width, box.height, fit)
        }
      }}
    />
  )
}
