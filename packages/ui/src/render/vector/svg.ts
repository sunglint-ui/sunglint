import { SaxesParser } from "saxes"
import { SVGPathData } from "svg-pathdata"
import { colorChannels, resolvedPaint, withAlpha as colorWithAlpha, type Color, type RawColor } from "../color"
import type { PaintColor } from "../theme"
import type { ImageFit } from "../../runtime/image-view"
import {
  multiplyAffine, recordVector, type Affine, type VectorCanvas, type VectorDrawing, type VectorLinearGradient,
  type VectorPaint,
} from "./canvas"

type Attributes = Record<string, string | undefined>

interface Element {
  name: string
  attributes: Attributes
  children: Element[]
}

interface SvgViewport {
  width: number
  height: number
  gradients: Map<string, Element>
}

const namespace = "http://www.w3.org/2000/svg"
const descriptive = new Set(["title", "desc", "metadata"])
const defaults = {
  color: "black", fill: "black", "fill-rule": "nonzero", "fill-opacity": "1",
  stroke: "none", "stroke-opacity": "1", "stroke-width": "1", "stroke-linecap": "butt",
  "stroke-linejoin": "miter", "stroke-miterlimit": "4", visibility: "visible",
}
const inherited = Object.keys(defaults) as (keyof typeof defaults)[]
const presentation = new Set([...inherited, "display", "opacity", "stop-color", "stop-opacity"])
const geometry: Readonly<Record<string, readonly string[] | undefined>> = {
  svg: ["width", "height", "viewBox", "preserveAspectRatio", "version"],
  g: [],
  linearGradient: ["x1", "y1", "x2", "y2", "gradientUnits", "gradientTransform", "spreadMethod"],
  stop: ["offset"],
  path: ["d"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  polyline: ["points"],
  polygon: ["points"],
}
const namedColors: Readonly<Record<string, Color>> = {
  black: "#000", white: "#fff", red: "#f00", lime: "#0f0", blue: "#00f",
  yellow: "#ff0", aqua: "#0ff", cyan: "#0ff", magenta: "#f0f", fuchsia: "#f0f",
  gray: "#808080", grey: "#808080", silver: "#c0c0c0", maroon: "#800000",
  purple: "#800080", green: "#008000", olive: "#808000", navy: "#000080",
  teal: "#008080", orange: "#ffa500", transparent: "#0000",
}
const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

function unsupported(): never {
  throw new Error("SVG feature outside the shared vector subset.")
}

function parseXml(markup: string): Element {
  const parser = new SaxesParser({ xmlns: true })
  const stack: Element[] = []
  let root: Element | undefined
  let rootNamespace: string | undefined
  parser.on("error", unsupported)
  parser.on("doctype", unsupported)
  parser.on("processinginstruction", unsupported)
  const checkText = (text: string) => {
    if (text.trim() && !stack.some(element => descriptive.has(element.name))) unsupported()
  }
  parser.on("text", checkText)
  parser.on("cdata", checkText)
  parser.on("opentag", tag => {
    if (stack.length >= 128 || tag.local === "style") unsupported()
    if (!root) {
      if (tag.local !== "svg" || (tag.uri !== "" && tag.uri !== namespace)) unsupported()
      rootNamespace = tag.uri
    }
    if (tag.uri !== rootNamespace) unsupported()
    const attributes: Attributes = Object.create(null)
    for (const { name, value, prefix } of Object.values(tag.attributes)) {
      if (name !== "xmlns" && prefix !== "xmlns") attributes[name] = value.trim()
    }
    const element = { name: tag.local, attributes, children: [] }
    const parent = stack.at(-1)
    if (parent) parent.children.push(element)
    else if (root) unsupported()
    else root = element
    stack.push(element)
  })
  parser.on("closetag", () => { stack.pop() })
  parser.write(markup).close()
  return root ?? unsupported()
}

function scalar(value: string): number {
  const result = Number(value)
  if (!numberPattern.test(value) || !Number.isFinite(result)) unsupported()
  return result
}

function length(value: string | undefined, fallback = 0): number {
  return value === undefined ? fallback : scalar(value.replace(/px$/i, ""))
}

function numbers(value: string): number[] {
  const input = value.trim()
  return input ? input.split(/\s*,\s*|\s+/).map(scalar) : []
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function percentageOrNumber(value: string, scale = 1): number {
  return value.endsWith("%") ? clamp(scalar(value.slice(0, -1)) / 100) : clamp(scalar(value) / scale)
}

function rgba(channels: readonly number[]): Color {
  return ("#" + channels.map(value => Math.round(value * 255).toString(16).padStart(2, "0")).join("")) as Color
}

function color(value: string, currentColor: Color): Color {
  value = value.toLowerCase()
  if (value === "currentcolor") return currentColor
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(value)) return value as Color
  if (Object.hasOwn(namedColors, value)) return namedColors[value]
  const rgb = /^rgba?\((.+)\)$/.exec(value)
  if (rgb) {
    const channels = rgb[1].trim().split(/\s*[,/]\s*|\s+/)
    if (channels.length === 3 || channels.length === 4) {
      const [red, green, blue, alpha = "1"] = channels
      return rgba([percentageOrNumber(red, 255), percentageOrNumber(green, 255),
        percentageOrNumber(blue, 255), percentageOrNumber(alpha)])
    }
  }
  return unsupported()
}

/** SVG source colours are data, not theme colours, so they paint as raw colours. */
function withOpacity(value: Color, opacity: number): RawColor {
  if (opacity === 1) return resolvedPaint(value)
  const channels = colorChannels(value)
  channels[3] *= opacity
  return resolvedPaint(rgba(channels))
}

interface DynamicColorContext {
  readonly themeColor?: PaintColor
  readonly resolveColor?: (color: PaintColor) => Color
  readonly strokeWidthOverride?: number
}

function paint(
  value: string,
  current: Color,
  opacity: number,
  viewport: SvgViewport,
  dynamic?: DynamicColorContext,
): VectorPaint | undefined {
  if (value.toLowerCase() === "none" || opacity === 0) return
  const reference = /^url\(\s*(["']?)#([^)\s"']+)\1\s*\)$/.exec(value)
  if (reference) return gradient(reference[2], viewport, current, opacity)
  if (value.toLowerCase() === "currentcolor" && dynamic?.themeColor !== undefined) {
    if (opacity === 1) return dynamic.themeColor
    const resolved = dynamic.resolveColor?.(dynamic.themeColor)
    if (resolved) return colorWithAlpha(resolved, opacity)
    if (dynamic.themeColor.startsWith("#")) return colorWithAlpha(dynamic.themeColor as Color, opacity)
  }
  return withOpacity(color(value, current), opacity)
}

function gradient(id: string, viewport: SvgViewport, current: Color, opacity: number): VectorLinearGradient {
  const element = viewport.gradients.get(id) ?? unsupported()
  const a = styled(element)
  if (a.spreadMethod !== undefined) choice(a.spreadMethod, "pad")
  const units = choice(a.gradientUnits ?? "objectBoundingBox", "objectBoundingBox", "userSpaceOnUse")
  const box = units === "objectBoundingBox"
  function position(value: string, extent: number): number {
    if (value.endsWith("%")) return scalar(value.slice(0, -1)) / 100 * (box ? 1 : extent)
    return box ? scalar(value) : length(value)
  }
  const gradientColor = color(a.color ?? "currentColor", current)
  const stops: [number, RawColor][] = []
  for (const child of element.children) {
    if (descriptive.has(child.name)) continue
    if (child.name !== "stop") unsupported()
    const stop = styled(child)
    const offset = percentageOrNumber(stop.offset ?? "0")
    const currentColor = color(stop.color ?? "currentColor", gradientColor)
    const rgba = color(stop["stop-color"] ?? "black", currentColor)
    stops.push([offset, withOpacity(rgba, opacity * percentageOrNumber(stop["stop-opacity"] ?? "1"))])
  }
  return {
    from: [position(a.x1 ?? "0%", viewport.width), position(a.y1 ?? "0%", viewport.height)],
    to: [position(a.x2 ?? "100%", viewport.width), position(a.y2 ?? "0%", viewport.height)],
    units, stops, transform: a.gradientTransform ? transform(a.gradientTransform) : undefined,
  }
}


function choice<const T extends string>(value: string, ...options: T[]): T {
  return options.find(option => option === value) ?? unsupported()
}

function transform(value: string): Affine {
  let rest = value
  let result: Affine = [1, 0, 0, 1, 0, 0]
  const radians = Math.PI / 180
  while (rest) {
    const match = /^([A-Za-z]+)\s*\(([^()]*)\)\s*(?:,\s*)?/.exec(rest)
    if (!match) unsupported()
    const [, verb, list] = match
    const args = numbers(list)
    const [a, b, c, d, e, f] = args
    const count = args.length
    let next: Affine
    if (verb === "matrix" && count === 6) next = [a, b, c, d, e, f]
    else if (verb === "translate" && (count === 1 || count === 2)) next = [1, 0, 0, 1, a, b ?? 0]
    else if (verb === "scale" && (count === 1 || count === 2)) next = [a, 0, 0, b ?? a, 0, 0]
    else if (verb === "rotate" && (count === 1 || count === 3)) {
      const cos = Math.cos(a * radians), sin = Math.sin(a * radians)
      const x = b ?? 0, y = c ?? 0
      next = [cos, sin, -sin, cos, x - x * cos + y * sin, y - x * sin - y * cos]
    } else if (verb === "skewX" && count === 1) next = [1, 0, Math.tan(a * radians), 1, 0, 0]
    else if (verb === "skewY" && count === 1) next = [1, Math.tan(a * radians), 0, 1, 0, 0]
    else unsupported()
    result = multiplyAffine(result, next)
    rest = rest.slice(match[0].length)
  }
  return result
}

function path(canvas: VectorCanvas, data: string): void {
  const { ARC, MOVE_TO, LINE_TO, HORIZ_LINE_TO, VERT_LINE_TO, QUAD_TO, CURVE_TO, CLOSE_PATH } = SVGPathData
  const { commands } = new SVGPathData(data).toAbs().normalizeST().transform(command =>
    command.type === ARC && (command.rX === 0 || command.rY === 0)
      ? { type: LINE_TO, relative: false, x: command.x, y: command.y }
      : command).aToC()
  let x = 0, y = 0, startX = 0, startY = 0
  for (const command of commands) {
    for (const value of Object.values(command)) if (typeof value === "number" && !Number.isFinite(value)) unsupported()
    switch (command.type) {
      case MOVE_TO: canvas.moveTo(startX = command.x, startY = command.y); break
      case LINE_TO: canvas.lineTo(command.x, command.y); break
      case HORIZ_LINE_TO: canvas.lineTo(command.x, y); break
      case VERT_LINE_TO: canvas.lineTo(x, command.y); break
      case QUAD_TO: canvas.quadTo(command.x1, command.y1, command.x, command.y); break
      case CURVE_TO: canvas.bezierTo(command.x1, command.y1, command.x2, command.y2, command.x, command.y); break
      case CLOSE_PATH: canvas.closePath(); x = startX; y = startY; break
      default: unsupported()
    }
    if ("x" in command) x = command.x
    if ("y" in command) y = command.y
  }
}

function shape(canvas: VectorCanvas, name: string, a: Attributes): void {
  canvas.beginPath()
  switch (name) {
    case "path":
      path(canvas, a.d ?? "")
      break
    case "rect": {
      const rx = length(a.rx ?? a.ry), ry = length(a.ry ?? a.rx)
      canvas.roundedRect(length(a.x), length(a.y), length(a.width), length(a.height), rx, ry)
      break
    }
    case "circle":
      canvas.circle(length(a.cx), length(a.cy), length(a.r))
      break
    case "ellipse":
      canvas.ellipse(length(a.cx), length(a.cy), length(a.rx), length(a.ry))
      break
    case "line":
      canvas.moveTo(length(a.x1), length(a.y1))
      canvas.lineTo(length(a.x2), length(a.y2))
      break
    case "polyline":
    case "polygon": {
      const points = numbers(a.points ?? "")
      if (points.length % 2 !== 0) unsupported()
      if (points.length === 0) break
      canvas.moveTo(points[0], points[1])
      for (let index = 2; index < points.length; index += 2) canvas.lineTo(points[index], points[index + 1])
      if (name === "polygon") canvas.closePath()
      break
    }
  }
}

function styled(element: Element): Attributes {
  const fields = Object.hasOwn(geometry, element.name) && geometry[element.name]
  if (!fields) unsupported()
  const a = element.attributes
  for (const key of Object.keys(a)) {
    if (fields.includes(key) || presentation.has(key) || ["transform", "style", "id", "class", "role", "focusable"].includes(key)
      || key.startsWith("aria-") || key.startsWith("data-")) continue
    unsupported()
  }
  if (!a.style) return a
  const attributes: Attributes = { ...a }
  for (const declaration of a.style.split(";")) {
    if (!declaration.trim()) continue
    const match = /^\s*([a-z-]+)\s*:\s*(.+?)\s*$/i.exec(declaration)
    if (!match || !presentation.has(match[1].toLowerCase())) unsupported()
    attributes[match[1].toLowerCase()] = match[2]
  }
  return attributes
}

function render(
  element: Element,
  canvas: VectorCanvas,
  parent: typeof defaults,
  viewport: SvgViewport,
  root = false,
  dynamic?: DynamicColorContext,
): void {
  if (descriptive.has(element.name) || element.name === "defs" || element.name === "linearGradient") return
  if (element.name === "svg" && !root) unsupported()
  const a = styled(element)
  if (a.display === "none") return
  if (a.display !== undefined) choice(a.display, "inline", "block")
  const opacity = percentageOrNumber(a.opacity ?? "1")
  if (opacity === 0) return
  const style = { ...parent }
  for (const key of inherited) {
    const value = a[key]
    if (value !== undefined && value !== "inherit") style[key] = value
  }
  const hasDynamicCurrent = style.color.toLowerCase() === "currentcolor" && dynamic?.themeColor !== undefined
  const current = hasDynamicCurrent ? "#000000" as Color : color(style.color, color(parent.color, "#000"))
  style.color = hasDynamicCurrent ? "currentColor" : current
  const childDynamic = hasDynamicCurrent ? dynamic : undefined
  canvas.save()
  if (!root && a.transform) canvas.transform(...transform(a.transform))
  if (element.name === "svg" || element.name === "g") {
    if (opacity !== 1) unsupported()
    for (const child of element.children) render(child, canvas, style, viewport, false, childDynamic)
  } else if (choice(style.visibility, "visible", "hidden", "collapse") === "visible") {
    if (element.children.some(child => !descriptive.has(child.name))) unsupported()
    const fill = paint(style.fill, current, percentageOrNumber(style["fill-opacity"]) * opacity, viewport, childDynamic)
    const stroke = paint(style.stroke, current, percentageOrNumber(style["stroke-opacity"]) * opacity, viewport, childDynamic)
    if (fill && stroke && opacity !== 1) unsupported()
    shape(canvas, element.name, a)
    if (fill) canvas.fill(fill, choice(style["fill-rule"], "nonzero", "evenodd"))
    if (stroke) canvas.stroke(stroke, {
      width: childDynamic?.strokeWidthOverride !== undefined && a["stroke-width"] === undefined
        ? childDynamic.strokeWidthOverride
        : length(style["stroke-width"]),
      cap: choice(style["stroke-linecap"], "butt", "round", "square"),
      join: choice(style["stroke-linejoin"], "miter", "round", "bevel"),
      miterLimit: scalar(style["stroke-miterlimit"]),
    })
  }
  canvas.restore()
}

function collectGradients(root: Element, gradients: Map<string, Element>): void {
  if (root.name === "linearGradient" && root.attributes.id && !gradients.has(root.attributes.id)) {
    gradients.set(root.attributes.id, root)
  }
  for (const child of root.children) collectGradients(child, gradients)
}

function viewBoxTransform(canvas: VectorCanvas, width: number, height: number, box: number[], aspect: string): void {
  const [x, y, w, h] = box
  const sx = width / w, sy = height / h
  if (aspect === "none") {
    canvas.transform(sx, 0, 0, sy, -x * sx, -y * sy)
    return
  }
  const align = /^x(Min|Mid|Max)Y(Min|Mid|Max)(?:\s+(meet|slice))?$/.exec(aspect)
  if (!align) unsupported()
  const scale = align[3] === "slice" ? Math.max(sx, sy) : Math.min(sx, sy)
  const factors = { Min: 0, Mid: 0.5, Max: 1 }
  const ax = factors[align[1] as keyof typeof factors]
  const ay = factors[align[2] as keyof typeof factors]
  canvas.transform(scale, 0, 0, scale, (width - w * scale) * ax - x * scale, (height - h * scale) * ay - y * scale)
}

/** Return a drawing for the supported static SVG subset, or defer to the host's SVG decoder. */
export function parseVectorSvg(markup: string): VectorDrawing | undefined {
  try {
    const root = parseXml(markup)
    const a = root.attributes
    const viewBox = a.viewBox === undefined ? undefined : numbers(a.viewBox)
    if (viewBox && (viewBox.length !== 4 || !(viewBox[2] > 0 && viewBox[3] > 0))) return
    const width = length(a.width, viewBox ? length(a.height, viewBox[3]) / viewBox[3] * viewBox[2] : 300)
    const height = length(a.height, viewBox ? width / viewBox[2] * viewBox[3] : 150)
    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) return
    const viewport: SvgViewport = { width: viewBox?.[2] ?? width, height: viewBox?.[3] ?? height, gradients: new Map() }
    collectGradients(root, viewport.gradients)
    return recordVector(width, height, canvas => {
      if (a.transform) canvas.transform(...transform(a.transform))
      if (viewBox) viewBoxTransform(canvas, width, height, viewBox, a.preserveAspectRatio ?? "xMidYMid")
      render(root, canvas, defaults, viewport, true)
    }, value => value as Color)
  } catch {
    return undefined
  }
}

export type VectorIconAttributes = Readonly<Record<string, string | number | undefined>>
export type VectorIconNode = readonly [tag: string, attrs: VectorIconAttributes]

export interface VectorIconDrawOptions {
  /** Paint color applied to `currentColor` (and Lucide default strokes). Defaults to `"text"`. */
  readonly color?: PaintColor
  /** Optional resolver converting theme `PaintColor` to concrete `Color` when opacity < 1 is applied. */
  readonly resolveColor?: (color: PaintColor) => Color
  /** Explicit viewBox `[minX, minY, width, height]`. Defaults to `[0, 0, 24, 24]`. */
  readonly viewBox?: readonly [number, number, number, number]
  /** How the icon fits the target rectangle. Defaults to `"contain"`. */
  readonly fit?: ImageFit
  /** Stroke width in viewBox coordinates (or visual px when `absoluteStrokeWidth` is true). Defaults to `2`. */
  readonly strokeWidth?: number
  /** Scale stroke width inversely with rendered size so visual stroke weight stays constant. */
  readonly absoluteStrokeWidth?: boolean
  readonly lineCap?: "butt" | "round" | "square"
  readonly lineJoin?: "miter" | "round" | "bevel"
}

function aspectForFit(fit: ImageFit | undefined): string {
  if (fit === "fill") return "none"
  if (fit === "cover") return "xMidYMid slice"
  return "xMidYMid meet"
}

/**
 * Draw declarative icon nodes (such as Lucide's `IconNode` arrays) directly onto a `VectorCanvas`
 * while preserving theme `PaintColor` reactivity.
 */
export function drawIconNodes(
  canvas: VectorCanvas,
  width: number,
  height: number,
  nodes: readonly VectorIconNode[],
  options: VectorIconDrawOptions = {},
): void {
  if (!(width > 0 && height > 0)) return
  const viewBox = options.viewBox ?? [0, 0, 24, 24]
  const vbWidth = viewBox[2] > 0 ? viewBox[2] : 24
  const vbHeight = viewBox[3] > 0 ? viewBox[3] : 24
  const themeColor: PaintColor = options.color ?? "text"
  const baseStroke = options.strokeWidth ?? 2
  const renderSize = Math.max(1, Math.min(width, height))
  const effectiveStroke = options.absoluteStrokeWidth ? (baseStroke * vbWidth) / renderSize : baseStroke
  const lineCap = options.lineCap ?? "round"
  const lineJoin = options.lineJoin ?? "round"
  const emptyViewport: SvgViewport = { width: vbWidth, height: vbHeight, gradients: new Map() }
  const dynamic: DynamicColorContext = {
    themeColor,
    resolveColor: options.resolveColor,
    strokeWidthOverride: effectiveStroke,
  }

  canvas.save()
  viewBoxTransform(canvas, width, height, [...viewBox], aspectForFit(options.fit))
  for (const [tag, rawAttrs] of nodes) {
    if (!Object.hasOwn(geometry, tag)) continue
    const attrs: Attributes = Object.create(null)
    for (const [k, v] of Object.entries(rawAttrs)) {
      if (v !== undefined) attrs[k] = String(v)
    }
    const opacity = attrs.opacity !== undefined ? percentageOrNumber(attrs.opacity) : 1
    if (opacity === 0) continue

    canvas.save()
    if (attrs.transform) canvas.transform(...transform(attrs.transform))
    shape(canvas, tag, attrs)

    const fillAttr = attrs.fill ?? "none"
    const strokeAttr = attrs.stroke ?? "currentColor"
    const fill = paint(fillAttr, "#000000" as Color, percentageOrNumber(attrs["fill-opacity"] ?? "1") * opacity, emptyViewport, dynamic)
    const stroke = paint(strokeAttr, "#000000" as Color, percentageOrNumber(attrs["stroke-opacity"] ?? "1") * opacity, emptyViewport, dynamic)
    const strokeW = attrs["stroke-width"] !== undefined ? length(attrs["stroke-width"]) : effectiveStroke

    if (fill) canvas.fill(fill, choice(attrs["fill-rule"] ?? "nonzero", "nonzero", "evenodd"))
    if (stroke) {
      canvas.stroke(stroke, {
        width: strokeW,
        cap: choice(attrs["stroke-linecap"] ?? lineCap, "butt", "round", "square"),
        join: choice(attrs["stroke-linejoin"] ?? lineJoin, "miter", "round", "bevel"),
        miterLimit: scalar(attrs["stroke-miterlimit"] ?? "4"),
      })
    }
    canvas.restore()
  }
  canvas.restore()
}

/**
 * Render inline SVG markup directly onto a `VectorCanvas`, binding `currentColor` to a theme `PaintColor`.
 * Returns `false` if the SVG uses features outside the shared vector subset so callers can fall back to `drawSvg`.
 */
export function drawVectorSvg(
  canvas: VectorCanvas,
  width: number,
  height: number,
  markup: string,
  options: VectorIconDrawOptions = {},
): boolean {
  if (!(width > 0 && height > 0)) return true
  try {
    const root = parseXml(markup)
    const a = root.attributes
    const viewBox = a.viewBox === undefined ? undefined : numbers(a.viewBox)
    if (viewBox && (viewBox.length !== 4 || !(viewBox[2] > 0 && viewBox[3] > 0))) return false
    const intrinsicW = length(a.width, viewBox ? length(a.height, viewBox[3]) / viewBox[3] * viewBox[2] : 24)
    const intrinsicH = length(a.height, viewBox ? intrinsicW / viewBox[2] * viewBox[3] : 24)
    if (!(intrinsicW > 0 && intrinsicH > 0 && Number.isFinite(intrinsicW) && Number.isFinite(intrinsicH))) return false
    const box = viewBox ?? [0, 0, intrinsicW, intrinsicH]
    const viewport: SvgViewport = { width: box[2], height: box[3], gradients: new Map() }
    collectGradients(root, viewport.gradients)
    const themeColor: PaintColor = options.color ?? "text"
    const effectiveStroke = options.strokeWidth !== undefined && options.absoluteStrokeWidth
      ? (options.strokeWidth * box[2]) / Math.max(1, Math.min(width, height))
      : options.strokeWidth
    const svgDefaults = {
      ...defaults,
      color: "currentColor",
      ...(a.fill === undefined ? {} : { fill: a.fill }),
      ...(a.stroke === undefined ? {} : { stroke: a.stroke }),
      ...(effectiveStroke === undefined ? {} : { "stroke-width": String(effectiveStroke) }),
    }
    canvas.save()
    try {
      if (a.transform) canvas.transform(...transform(a.transform))
      viewBoxTransform(canvas, width, height, box, options.fit ? aspectForFit(options.fit) : (a.preserveAspectRatio ?? "xMidYMid"))
      render(root, canvas, svgDefaults, viewport, true, {
        themeColor,
        resolveColor: options.resolveColor,
        strokeWidthOverride: effectiveStroke,
      })
    } finally {
      canvas.restore()
    }
    return true
  } catch {
    return false
  }
}
