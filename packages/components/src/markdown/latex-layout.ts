import { rawColor, type Color, type DrawCanvas, type PaintColor, type VectorCanvas } from "@sunglint/ui"
import type { MathAccentKind, MathFontVariant, MathNode } from "./latex-parser"

export type MathStyle = "display" | "text" | "script" | "scriptscript"

export interface MathBox {
  readonly width: number
  readonly ascent: number
  readonly descent: number
  readonly height: number
  paint(canvas: DrawCanvas, x: number, baselineY: number, color: PaintColor): void
}

export interface MathLayoutOptions {
  readonly fontSize?: number
  readonly display?: boolean
  readonly serifFamily?: string
  readonly sansFamily?: string
  readonly monoFamily?: string
}

export type MathTextMeasurer = (font: string, text: string) => number

export interface InlineMathRun {
  readonly text: string
  readonly italic?: boolean
  readonly bold?: boolean
  readonly mono?: boolean
}

export type InlineMathProjection =
  | { readonly kind: "flat"; readonly runs: readonly InlineMathRun[] }
  | { readonly kind: "box" }

interface LayoutEnv {
  readonly baseSize: number
  readonly style: MathStyle
  readonly variant?: MathFontVariant
  readonly color?: PaintColor
  readonly serifFamily: string
  readonly sansFamily: string
  readonly monoFamily: string
  readonly measureText: MathTextMeasurer
}

const DEFAULT_SERIF = 'Georgia, "Times New Roman", serif'
const DEFAULT_SANS = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
const DEFAULT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace'

const STYLE_SCALE: Readonly<Record<MathStyle, number>> = {
  display: 1,
  text: 1,
  script: 0.72,
  scriptscript: 0.56,
}

function scriptStyle(style: MathStyle): MathStyle {
  return style === "display" || style === "text" ? "script" : "scriptscript"
}

function fracChildStyle(style: MathStyle, forced?: "auto" | "display" | "text"): MathStyle {
  if (forced === "display") return "display"
  if (forced === "text") return "text"
  if (style === "display") return "text"
  if (style === "text") return "script"
  return "scriptscript"
}

function fontSizeFor(env: LayoutEnv): number {
  return Math.max(8, env.baseSize * STYLE_SCALE[env.style])
}

function axisHeightFor(size: number): number {
  return size * 0.28
}

// ---------------------------------------------------------------------------
// Unicode mathematical alphabet & superscript/subscript maps
// ---------------------------------------------------------------------------
const BLACKBOARD_BOLD: Readonly<Record<string, string>> = {
  A: "𝔸", B: "𝔹", C: "ℂ", D: "𝔻", E: "𝔼", F: "𝔽", G: "𝔾", H: "ℍ", I: "𝕀", J: "𝕁",
  K: "𝕂", L: "𝕃", M: "𝕄", N: "ℕ", O: "𝕆", P: "ℙ", Q: "ℚ", R: "ℝ", S: "𝕊", T: "𝕋",
  U: "𝕌", V: "𝕍", W: "𝕎", X: "𝕏", Y: "𝕐", Z: "ℤ",
  "0": "𝟘", "1": "𝟙", "2": "𝟚", "3": "𝟛", "4": "𝟜", "5": "𝟝", "6": "𝟞", "7": "𝟟", "8": "𝟠", "9": "𝟡",
}

const CALLIGRAPHIC: Readonly<Record<string, string>> = {
  A: "𝒜", B: "ℬ", C: "𝒞", D: "𝒟", E: "ℰ", F: "ℱ", G: "𝒢", H: "ℋ", I: "ℐ", J: "𝒥",
  K: "𝒦", L: "ℒ", M: "ℳ", N: "𝒩", O: "𝒪", P: "𝒫", Q: "𝒬", R: "ℛ", S: "𝒮", T: "𝒯",
  U: "𝒰", V: "𝒱", W: "𝒲", X: "𝒳", Y: "𝒴", Z: "𝒵",
}

const FRAKTUR: Readonly<Record<string, string>> = {
  A: "𝔄", B: "𝔅", C: "ℭ", D: "𝔇", E: "𝔈", F: "𝔉", G: "𝔊", H: "ℌ", I: "ℑ", J: "𝔍",
  K: "𝔎", L: "𝔏", M: "𝔐", N: "𝔑", O: "𝔒", P: "𝔓", Q: "𝔔", R: "ℜ", S: "𝔖", T: "𝔗",
  U: "𝔘", V: "𝔙", W: "𝔚", X: "𝔛", Y: "𝔜", Z: "ℨ",
  a: "𝔞", b: "𝔟", c: "𝔠", d: "𝔡", e: "𝔢", f: "𝔣", g: "𝔤", h: "𝔥", i: "𝔦", j: "𝔧",
  k: "𝔨", l: "𝔩", m: "𝔪", n: "𝔫", o: "𝔬", p: "𝔭", q: "𝔮", r: "𝔯", s: "𝔰", t: "𝔱",
  u: "𝔲", v: "𝔳", w: "𝔴", x: "𝔵", y: "𝔶", z: "𝔷",
}

const UNICODE_SUPERSCRIPT: Readonly<Record<string, string>> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
  n: "ⁿ", i: "ⁱ", T: "ᵀ", "*": "∗", "′": "′",
}

const UNICODE_SUBSCRIPT: Readonly<Record<string, string>> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
  "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎",
  a: "ₐ", e: "ₑ", h: "ₕ", i: "ᵢ", j: "ⱼ", k: "ₖ", l: "ₗ", m: "ₘ",
  n: "ₙ", o: "ₒ", p: "ₚ", r: "ᵣ", s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ", x: "ₓ",
}

function mapAlphabet(text: string, variant?: MathFontVariant): string {
  if (variant === "bb") return [...text].map(c => BLACKBOARD_BOLD[c] ?? c).join("")
  if (variant === "cal") return [...text].map(c => CALLIGRAPHIC[c] ?? c).join("")
  if (variant === "frak") return [...text].map(c => FRAKTUR[c] ?? c).join("")
  return text
}

const CSS_MATH_COLORS: Readonly<Record<string, Color>> = {
  red: "#ef4444", blue: "#3b82f6", green: "#22c55e", orange: "#f97316",
  purple: "#a855f7", teal: "#14b8a6", cyan: "#06b6d4", pink: "#ec4899",
  amber: "#f59e0b", indigo: "#6366f1", gray: "#6b7280", grey: "#6b7280",
  black: "#000000", white: "#ffffff",
}

function resolveMathColor(spec: string): PaintColor | undefined {
  const lower = spec.trim().toLowerCase()
  if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/.test(lower)) return rawColor(lower as Color)
  if (lower in CSS_MATH_COLORS) return rawColor(CSS_MATH_COLORS[lower])
  return undefined
}

function makeFont(env: LayoutEnv, size: number, italic: boolean): string {
  const v = env.variant
  let weight = 400
  let useItalic = italic
  let family = env.serifFamily
  if (v === "bf") {
    weight = 700
    useItalic = false
  } else if (v === "rm" || v === "text") {
    useItalic = false
    if (v === "text") family = env.sansFamily
  } else if (v === "it") {
    useItalic = true
  } else if (v === "sf") {
    useItalic = false
    family = env.sansFamily
  } else if (v === "tt") {
    useItalic = false
    family = env.monoFamily
  } else if (v === "bb" || v === "cal" || v === "frak") {
    useItalic = false
  }
  return `${useItalic ? "italic " : ""}${weight} ${Math.round(size * 10) / 10}px ${family}`
}

function makeEmptyBox(): MathBox {
  return { width: 0, ascent: 0, descent: 0, height: 0, paint() {} }
}

function makeGlyphBox(
  text: string,
  font: string,
  size: number,
  measureText: MathTextMeasurer,
  overrideColor?: PaintColor,
  extraAscent = 0,
  extraDescent = 0,
): MathBox {
  const rawW = text.length > 0 ? measureText(font, text) : 0
  const width = Number.isFinite(rawW) && rawW >= 0 ? rawW : text.length * size * 0.55
  const ascent = size * 0.8 + extraAscent
  const descent = size * 0.24 + extraDescent
  const lineHeight = Math.ceil(size * 1.15)
  // `fillText` positions the top of the line box; baseline sits ~0.82 * lineHeight below top.
  const topOffset = lineHeight * 0.8

  return {
    width,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, defaultColor) {
      if (!text) return
      canvas.fillText(text, x, baselineY - topOffset, {
        font,
        color: overrideColor ?? defaultColor,
        align: "start",
        lineHeight,
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Stretchy Delimiter Vector Renderer
// ---------------------------------------------------------------------------
function makeDelimiterBox(
  delim: string,
  targetAscent: number,
  targetDescent: number,
  env: LayoutEnv,
): MathBox {
  if (!delim) return makeEmptyBox()
  const size = fontSizeFor(env)
  const total = targetAscent + targetDescent
  const axis = axisHeightFor(size)

  // Small expressions: draw standard glyph cleanly.
  if (total <= size * 1.38) {
    const font = makeFont({ ...env, variant: "rm" }, size, false)
    return makeGlyphBox(delim, font, size, env.measureText, env.color)
  }

  // Symmetric extension about the math axis.
  const half = Math.max(targetAscent - axis, targetDescent + axis, size * 0.72) + size * 0.08
  const ascent = axis + half
  const descent = Math.max(0, half - axis)
  const height = ascent + descent
  const strokeW = Math.max(1.15, Math.min(2.1, size * 0.085))
  const width = delim === "|" ? Math.max(5, size * 0.34)
    : delim === "‖" ? Math.max(8, size * 0.52)
    : delim === "{" || delim === "}" ? Math.max(10, Math.min(16, size * 0.62 + height * 0.05))
    : Math.max(7, Math.min(13, size * 0.45 + height * 0.04))

  const overrideColor = env.color

  return {
    width,
    ascent,
    descent,
    height,
    paint(canvas, x, baselineY, defaultColor) {
      const color = overrideColor ?? defaultColor
      const top = baselineY - ascent
      const bot = baselineY + descent
      const mid = (top + bot) * 0.5
      const pad = 1.5
      const drawW = Math.ceil(width + 4)
      const drawH = Math.ceil(height + 4)

      canvas.drawVector(x - 2, top - 2, drawW, drawH, v => {
        const lx = 2
        const rx = 2 + width
        const mx = 2 + width * 0.5
        const ty = 2 + pad
        const by = 2 + height - pad
        const my = 2 + height * 0.5
        const hook = Math.min(width * 0.58, height * 0.2)

        v.beginPath()
        switch (delim) {
          case "(":
            v.moveTo(rx - 1.5, ty)
            v.bezierTo(lx + 1, ty + height * 0.22, lx + 1, by - height * 0.22, rx - 1.5, by)
            break
          case ")":
            v.moveTo(lx + 1.5, ty)
            v.bezierTo(rx - 1, ty + height * 0.22, rx - 1, by - height * 0.22, lx + 1.5, by)
            break
          case "[":
            v.moveTo(rx - 1.5, ty)
            v.lineTo(lx + 2, ty)
            v.lineTo(lx + 2, by)
            v.lineTo(rx - 1.5, by)
            break
          case "]":
            v.moveTo(lx + 1.5, ty)
            v.lineTo(rx - 2, ty)
            v.lineTo(rx - 2, by)
            v.lineTo(lx + 1.5, by)
            break
          case "{": {
            const c = Math.min(hook, (my - ty) * 0.45)
            v.moveTo(rx - 1.5, ty)
            v.quadTo(mx, ty, mx, ty + c)
            v.lineTo(mx, my - c)
            v.quadTo(mx, my, lx + 1.5, my)
            v.quadTo(mx, my, mx, my + c)
            v.lineTo(mx, by - c)
            v.quadTo(mx, by, rx - 1.5, by)
            break
          }
          case "}": {
            const c = Math.min(hook, (my - ty) * 0.45)
            v.moveTo(lx + 1.5, ty)
            v.quadTo(mx, ty, mx, ty + c)
            v.lineTo(mx, my - c)
            v.quadTo(mx, my, rx - 1.5, my)
            v.quadTo(mx, my, mx, my + c)
            v.lineTo(mx, by - c)
            v.quadTo(mx, by, lx + 1.5, by)
            break
          }
          case "|":
            v.moveTo(mx, ty)
            v.lineTo(mx, by)
            break
          case "‖":
            v.moveTo(mx - 2, ty)
            v.lineTo(mx - 2, by)
            v.moveTo(mx + 2, ty)
            v.lineTo(mx + 2, by)
            break
          case "⟨":
            v.moveTo(rx - 1.5, ty)
            v.lineTo(lx + 1.5, my)
            v.lineTo(rx - 1.5, by)
            break
          case "⟩":
            v.moveTo(lx + 1.5, ty)
            v.lineTo(rx - 1.5, my)
            v.lineTo(lx + 1.5, by)
            break
          case "⌊":
            v.moveTo(lx + 2, ty)
            v.lineTo(lx + 2, by)
            v.lineTo(rx - 1.5, by)
            break
          case "⌋":
            v.moveTo(rx - 2, ty)
            v.lineTo(rx - 2, by)
            v.lineTo(lx + 1.5, by)
            break
          case "⌈":
            v.moveTo(rx - 1.5, ty)
            v.lineTo(lx + 2, ty)
            v.lineTo(lx + 2, by)
            break
          case "⌉":
            v.moveTo(lx + 1.5, ty)
            v.lineTo(rx - 2, ty)
            v.lineTo(rx - 2, by)
            break
          default:
            v.moveTo(mx, ty)
            v.lineTo(mx, by)
            break
        }
        v.stroke(color, { width: strokeW, cap: "round", join: "round" })
        void mid
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Structural Node Layout Functions
// ---------------------------------------------------------------------------
function layoutRow(children: readonly MathNode[], env: LayoutEnv): MathBox {
  if (children.length === 0) return makeEmptyBox()
  const size = fontSizeFor(env)
  const boxes: MathBox[] = []
  const offsets: number[] = []
  let cursor = 0
  let ascent = 0
  let descent = 0

  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    const prev = i > 0 ? children[i - 1] : undefined

    // Determine whether `+` or `-` is unary (tight) vs binary (spaced).
    const isUnaryPrefix =
      child.type === "op" &&
      child.kind === "bin" &&
      (child.text === "+" || child.text === "−" || child.text === "±") &&
      (prev === undefined || (prev.type === "op" && prev.kind !== "close"))

    // Leading space before this atom.
    if (i > 0 && !isUnaryPrefix) {
      if (child.type === "op") {
        if (child.kind === "bin") cursor += size * 0.22
        else if (child.kind === "rel") cursor += size * 0.28
      } else if (prev?.type === "bigop") {
        cursor += size * 0.16
      } else if (prev?.type === "script" && prev.base.type === "bigop") {
        cursor += size * 0.16
      }
    }

    const box = layoutNode(child, env)
    boxes.push(box)
    offsets.push(cursor)
    cursor += box.width
    if (box.ascent > ascent) ascent = box.ascent
    if (box.descent > descent) descent = box.descent

    // Trailing space after this atom.
    const next = i + 1 < children.length ? children[i + 1] : undefined
    if (next && !isUnaryPrefix && child.type === "op") {
      if (child.kind === "bin") cursor += size * 0.22
      else if (child.kind === "rel") cursor += size * 0.28
      else if (child.kind === "punct") cursor += size * 0.16
    }
  }

  return {
    width: cursor,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, color) {
      for (let i = 0; i < boxes.length; i++) {
        boxes[i].paint(canvas, x + offsets[i], baselineY, color)
      }
    },
  }
}

function layoutFrac(node: Extract<MathNode, { type: "frac" }>, env: LayoutEnv): MathBox {
  const size = fontSizeFor(env)
  const axis = axisHeightFor(size)
  const childEnv: LayoutEnv = { ...env, style: fracChildStyle(env.style, node.style) }
  const num = layoutNode(node.num, childEnv)
  const den = layoutNode(node.den, childEnv)

  const ruleH = node.barThickness ?? Math.max(0.9, size * 0.06)
  const gap = Math.max(2, size * (env.style === "display" ? 0.18 : 0.13))
  const padX = Math.max(2, size * 0.14)
  const contentW = Math.max(num.width, den.width)
  const width = contentW + padX * 2

  const numBaselineOffset = axis + ruleH * 0.5 + gap + num.descent
  const denBaselineOffset = -axis + ruleH * 0.5 + gap + den.ascent

  const ascent = numBaselineOffset + num.ascent
  const descent = Math.max(0, denBaselineOffset + den.descent)
  const overrideColor = env.color

  return {
    width,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, defaultColor) {
      const color = overrideColor ?? defaultColor
      num.paint(canvas, x + (width - num.width) * 0.5, baselineY - numBaselineOffset, color)
      if (ruleH > 0) {
        canvas.fillRect(x + padX * 0.5, baselineY - axis - ruleH * 0.5, width - padX, ruleH, color)
      }
      den.paint(canvas, x + (width - den.width) * 0.5, baselineY + denBaselineOffset, color)
    },
  }
}

function layoutSqrt(node: Extract<MathNode, { type: "sqrt" }>, env: LayoutEnv): MathBox {
  const size = fontSizeFor(env)
  const body = layoutNode(node.body, env)
  const ruleH = Math.max(1, size * 0.065)
  const gapTop = Math.max(2.2, size * 0.16)
  const surdW = Math.max(9, size * 0.65)
  const padRight = Math.max(2, size * 0.12)

  let indexBox: MathBox | undefined
  let indexLeftPad = 0
  if (node.index) {
    indexBox = layoutNode(node.index, { ...env, style: "scriptscript" })
    indexLeftPad = Math.max(0, indexBox.width - surdW * 0.45)
  }

  const bodyAscent = Math.max(body.ascent, size * 0.72)
  const bodyDescent = body.descent
  const topYOffset = bodyAscent + gapTop + ruleH
  const indexTopOffset = indexBox ? bodyAscent * 0.52 + indexBox.ascent + 2 : 0
  const ascent = Math.max(topYOffset, indexTopOffset)
  const descent = bodyDescent
  const width = indexLeftPad + surdW + body.width + padRight
  const overrideColor = env.color

  return {
    width,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, defaultColor) {
      const color = overrideColor ?? defaultColor
      const bodyX = x + indexLeftPad + surdW
      const barY = baselineY - bodyAscent - gapTop - ruleH * 0.5
      const botY = baselineY + bodyDescent
      const hookY = baselineY - bodyAscent * 0.32

      if (indexBox) {
        const ix = x + Math.max(0, indexLeftPad + surdW * 0.42 - indexBox.width)
        const iy = hookY - indexBox.descent - 2
        indexBox.paint(canvas, ix, iy, color)
      }

      const vx = x + indexLeftPad
      const vw = Math.ceil(surdW + body.width + padRight + 4)
      const topBox = barY - 2
      const vh = Math.ceil(botY - topBox + 4)
      canvas.drawVector(vx - 1, topBox, vw, vh, (v: VectorCanvas) => {
        const ox = 1
        const oy = -topBox
        v.beginPath()
        v.moveTo(ox, hookY + oy + 2)
        v.lineTo(ox + surdW * 0.24, hookY + oy)
        v.lineTo(ox + surdW * 0.52, botY + oy - 0.5)
        v.lineTo(ox + surdW, barY + oy)
        v.lineTo(ox + surdW + body.width + padRight * 0.5, barY + oy)
        v.stroke(color, { width: ruleH, cap: "round", join: "round" })
      })

      body.paint(canvas, bodyX, baselineY, color)
    },
  }
}

function layoutBigOp(
  node: Extract<MathNode, { type: "bigop" }>,
  env: LayoutEnv,
  sup?: MathNode,
  sub?: MathNode,
): MathBox {
  const size = fontSizeFor(env)
  const isDisplay = env.style === "display"
  const stackLimits =
    node.limitsMode === "limits" ||
    (node.limitsMode === "auto" && isDisplay && !node.isIntegral)

  const opSize = node.textOp
    ? size
    : size * (isDisplay ? (node.isIntegral ? 1.65 : 1.48) : (node.isIntegral ? 1.25 : 1.15))
  const opFont = makeFont({ ...env, variant: "rm" }, opSize, false)
  const opBox = makeGlyphBox(node.symbol, opFont, opSize, env.measureText, env.color)

  // Center oversized symbol vertically on the math axis.
  const axis = axisHeightFor(size)
  const opHalf = (opBox.ascent + opBox.descent) * 0.5
  const opShift = node.textOp ? 0 : (opBox.ascent - opHalf) - axis
  const opAscent = opBox.ascent - opShift
  const opDescent = opBox.descent + opShift

  if (!sup && !sub) {
    return {
      width: opBox.width,
      ascent: opAscent,
      descent: opDescent,
      height: opAscent + opDescent,
      paint(canvas, x, baselineY, color) {
        opBox.paint(canvas, x, baselineY + opShift, color)
      },
    }
  }

  const limEnv: LayoutEnv = { ...env, style: scriptStyle(env.style) }
  const supBox = sup ? layoutNode(sup, limEnv) : undefined
  const subBox = sub ? layoutNode(sub, limEnv) : undefined

  if (stackLimits) {
    const gap = Math.max(1.5, size * 0.14)
    const width = Math.max(opBox.width, supBox?.width ?? 0, subBox?.width ?? 0)
    const supBaselineUp = supBox ? opAscent + gap + supBox.descent : 0
    const subBaselineDown = subBox ? opDescent + gap + subBox.ascent : 0
    const ascent = supBox ? supBaselineUp + supBox.ascent : opAscent
    const descent = subBox ? subBaselineDown + subBox.descent : opDescent
    return {
      width,
      ascent,
      descent,
      height: ascent + descent,
      paint(canvas, x, baselineY, color) {
        opBox.paint(canvas, x + (width - opBox.width) * 0.5, baselineY + opShift, color)
        if (supBox) {
          supBox.paint(canvas, x + (width - supBox.width) * 0.5, baselineY - supBaselineUp, color)
        }
        if (subBox) {
          subBox.paint(canvas, x + (width - subBox.width) * 0.5, baselineY + subBaselineDown, color)
        }
      },
    }
  }

  // Side limits (integrals & inline big operators).
  const baseBox: MathBox = {
    width: opBox.width,
    ascent: opAscent,
    descent: opDescent,
    height: opAscent + opDescent,
    paint(canvas, x, baselineY, color) {
      opBox.paint(canvas, x, baselineY + opShift, color)
    },
  }
  return attachSideScripts(baseBox, supBox, subBox, size, node.isIntegral ? -size * 0.08 : 0)
}

function attachSideScripts(
  base: MathBox,
  supBox: MathBox | undefined,
  subBox: MathBox | undefined,
  size: number,
  subKern = 0,
): MathBox {
  const axis = axisHeightFor(size)
  const scriptGap = Math.max(1, size * 0.06)
  let supShift = supBox ? Math.max(base.ascent * 0.58, axis + supBox.descent + size * 0.1) : 0
  let subShift = subBox ? Math.max(base.descent * 0.45 + size * 0.24, subBox.ascent - axis + size * 0.1) : 0

  if (supBox && subBox) {
    const clearance = (supShift - supBox.descent) - (-subShift + subBox.ascent)
    const minClearance = Math.max(1.5, size * 0.12)
    if (clearance < minClearance) {
      const spread = (minClearance - clearance) * 0.5
      supShift += spread
      subShift += spread
    }
  }

  const supX = base.width + scriptGap
  const subX = base.width + scriptGap + subKern
  const rightEdge = Math.max(
    base.width,
    supBox ? supX + supBox.width : 0,
    subBox ? subX + subBox.width : 0,
  )
  const ascent = Math.max(base.ascent, supBox ? supShift + supBox.ascent : 0)
  const descent = Math.max(base.descent, subBox ? subShift + subBox.descent : 0)

  return {
    width: rightEdge,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, color) {
      base.paint(canvas, x, baselineY, color)
      if (supBox) supBox.paint(canvas, x + supX, baselineY - supShift, color)
      if (subBox) subBox.paint(canvas, x + subX, baselineY + subShift, color)
    },
  }
}

function layoutStackBoxes(
  base: MathBox,
  overBox: MathBox | undefined,
  underBox: MathBox | undefined,
  size: number,
): MathBox {
  const gap = Math.max(1.5, size * 0.14)
  const width = Math.max(base.width, overBox?.width ?? 0, underBox?.width ?? 0)
  const overBaselineUp = overBox ? base.ascent + gap + overBox.descent : 0
  const underBaselineDown = underBox ? base.descent + gap + underBox.ascent : 0
  const ascent = overBox ? overBaselineUp + overBox.ascent : base.ascent
  const descent = underBox ? underBaselineDown + underBox.descent : base.descent

  return {
    width,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, color) {
      base.paint(canvas, x + (width - base.width) * 0.5, baselineY, color)
      if (overBox) {
        overBox.paint(canvas, x + (width - overBox.width) * 0.5, baselineY - overBaselineUp, color)
      }
      if (underBox) {
        underBox.paint(canvas, x + (width - underBox.width) * 0.5, baselineY + underBaselineDown, color)
      }
    },
  }
}

function layoutStack(node: Extract<MathNode, { type: "stack" }>, env: LayoutEnv): MathBox {
  const size = fontSizeFor(env)
  const base = layoutNode(node.base, env)
  const childEnv: LayoutEnv = { ...env, style: scriptStyle(env.style) }
  const overBox = node.over ? layoutNode(node.over, childEnv) : undefined
  const underBox = node.under ? layoutNode(node.under, childEnv) : undefined
  return layoutStackBoxes(base, overBox, underBox, size)
}

function layoutExtensibleArrow(node: Extract<MathNode, { type: "xarrow" }>, env: LayoutEnv): MathBox {
  const size = fontSizeFor(env)
  const childEnv: LayoutEnv = { ...env, style: scriptStyle(env.style) }
  const supBox = node.sup ? layoutNode(node.sup, childEnv) : undefined
  const subBox = node.sub ? layoutNode(node.sub, childEnv) : undefined
  const maxLabelW = Math.max(supBox?.width ?? 0, subBox?.width ?? 0)
  const arrowW = Math.max(size * 1.6, maxLabelW + size * 0.95)
  const axis = axisHeightFor(size)
  const isDouble = node.kind === "Right" || node.kind === "Left"
  const strokeW = Math.max(1.05, size * 0.068)
  const headHalf = Math.max(3.2, size * 0.24)
  const headLen = Math.max(4.5, size * 0.34)
  const halfShaft = isDouble ? Math.max(2.2, size * 0.14) : headHalf * 0.6
  const gap = Math.max(2, size * 0.14)
  const overrideColor = env.color

  const shaftAscent = axis + Math.max(headHalf, halfShaft)
  const shaftDescent = Math.max(0, Math.max(headHalf, halfShaft) - axis)
  const supBaselineUp = supBox ? shaftAscent + gap + supBox.descent : 0
  const subBaselineDown = subBox ? shaftDescent + gap + subBox.ascent : 0
  const ascent = Math.max(size * 0.6, supBox ? supBaselineUp + supBox.ascent : shaftAscent)
  const descent = Math.max(size * 0.15, subBox ? subBaselineDown + subBox.descent : shaftDescent)
  const padX = Math.max(2, size * 0.16)
  const totalW = arrowW + padX * 2

  return {
    width: totalW,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, defaultColor) {
      const color = overrideColor ?? defaultColor
      const arrowY = baselineY - axis
      const boxTop = arrowY - headHalf - 2
      const boxH = Math.ceil((headHalf + 2) * 2)
      const ax0 = padX
      const ax1 = padX + arrowW
      const cy = headHalf + 2

      canvas.drawVector(x, boxTop, Math.ceil(totalW + 2), boxH, v => {
        const hasRightHead = node.kind === "right" || node.kind === "Right" || node.kind === "leftrightarrow" || node.kind === "hookright"
        const hasLeftHead = node.kind === "left" || node.kind === "Left" || node.kind === "leftrightarrow"

        if (isDouble) {
          const dy = Math.max(1.5, size * 0.1)
          const leftEnd = hasLeftHead ? ax0 + headLen * 0.55 : ax0
          const rightEnd = hasRightHead ? ax1 - headLen * 0.55 : ax1
          v.beginPath()
          v.moveTo(leftEnd, cy - dy)
          v.lineTo(rightEnd, cy - dy)
          v.moveTo(leftEnd, cy + dy)
          v.lineTo(rightEnd, cy + dy)
          v.stroke(color, { width: strokeW, cap: "butt" })
        } else {
          const leftEnd = node.kind === "hookright" ? ax0 + 4 : ax0 + (hasLeftHead ? 1 : 0)
          const rightEnd = ax1 - (hasRightHead ? 1 : 0)
          v.beginPath()
          v.moveTo(leftEnd, cy)
          v.lineTo(rightEnd, cy)
          if (node.kind === "hookright") {
            const r = Math.max(2, size * 0.14)
            v.moveTo(leftEnd, cy - r * 2)
            v.quadTo(leftEnd - r * 1.4, cy - r * 2, leftEnd - r * 1.4, cy - r)
            v.quadTo(leftEnd - r * 1.4, cy, leftEnd, cy)
          }
          v.stroke(color, { width: strokeW, cap: "round" })
        }

        if (hasRightHead) {
          v.beginPath()
          v.moveTo(ax1 - headLen, cy - headHalf)
          v.lineTo(ax1, cy)
          v.lineTo(ax1 - headLen, cy + headHalf)
          v.stroke(color, { width: strokeW * 1.05, cap: "round", join: "round" })
        }
        if (hasLeftHead) {
          v.beginPath()
          v.moveTo(ax0 + headLen, cy - headHalf)
          v.lineTo(ax0, cy)
          v.lineTo(ax0 + headLen, cy + headHalf)
          v.stroke(color, { width: strokeW * 1.05, cap: "round", join: "round" })
        }
      })

      if (supBox) {
        supBox.paint(canvas, x + (totalW - supBox.width) * 0.5, baselineY - supBaselineUp, color)
      }
      if (subBox) {
        subBox.paint(canvas, x + (totalW - subBox.width) * 0.5, baselineY + subBaselineDown, color)
      }
    },
  }
}

function layoutScript(node: Extract<MathNode, { type: "script" }>, env: LayoutEnv): MathBox {
  if (node.base.type === "bigop") {
    return layoutBigOp(node.base, env, node.sup, node.sub)
  }
  const size = fontSizeFor(env)
  const base = layoutNode(node.base, env)
  const childEnv: LayoutEnv = { ...env, style: scriptStyle(env.style) }
  const supBox = node.sup ? layoutNode(node.sup, childEnv) : undefined
  const subBox = node.sub ? layoutNode(node.sub, childEnv) : undefined
  if (node.base.type === "accent" && (node.base.kind === "overbrace" || node.base.kind === "underbrace")) {
    return layoutStackBoxes(base, supBox, subBox, size)
  }
  return attachSideScripts(base, supBox, subBox, size)
}

function layoutDelim(node: Extract<MathNode, { type: "delim" }>, env: LayoutEnv): MathBox {
  const body = layoutNode(node.body, env)
  const left = makeDelimiterBox(node.left, body.ascent, body.descent, env)
  const right = makeDelimiterBox(node.right, body.ascent, body.descent, env)
  const pad = Math.max(1, fontSizeFor(env) * 0.08)
  const lx = 0
  const bx = left.width > 0 ? left.width + pad : 0
  const rx = bx + body.width + (right.width > 0 ? pad : 0)
  const width = rx + right.width
  const ascent = Math.max(body.ascent, left.ascent, right.ascent)
  const descent = Math.max(body.descent, left.descent, right.descent)

  return {
    width,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, color) {
      left.paint(canvas, x + lx, baselineY, color)
      body.paint(canvas, x + bx, baselineY, color)
      right.paint(canvas, x + rx, baselineY, color)
    },
  }
}

function layoutMatrix(node: Extract<MathNode, { type: "matrix" }>, env: LayoutEnv): MathBox {
  const size = fontSizeFor(env)
  const isSubstack = node.env === "substack"
  const cellStyle: MathStyle = isSubstack ? env.style
    : node.env === "smallmatrix" ? "script"
    : (node.env === "aligned" || node.env === "align" || node.env === "align*" || node.env === "gathered" || node.env === "gather")
      ? env.style
      : "text"
  const cellEnv: LayoutEnv = { ...env, style: cellStyle }

  const numRows = node.rows.length
  let numCols = 0
  for (let r = 0; r < numRows; r++) {
    if (node.rows[r].length > numCols) numCols = node.rows[r].length
  }
  if (numRows === 0 || numCols === 0) return makeEmptyBox()

  const cells: MathBox[][] = new Array(numRows)
  const colWidths = new Float64Array(numCols)
  const rowAscents = new Float64Array(numRows)
  const rowDescents = new Float64Array(numRows)
  const minAsc = isSubstack ? size * 0.56 : size * 0.72
  const minDesc = isSubstack ? size * 0.16 : size * 0.24

  for (let r = 0; r < numRows; r++) {
    cells[r] = new Array(numCols)
    let maxA = minAsc
    let maxD = minDesc
    for (let c = 0; c < numCols; c++) {
      const ast = node.rows[r][c]
      const box = ast ? layoutNode(ast, cellEnv) : makeEmptyBox()
      cells[r][c] = box
      if (box.width > colWidths[c]) colWidths[c] = box.width
      if (box.ascent > maxA) maxA = box.ascent
      if (box.descent > maxD) maxD = box.descent
    }
    rowAscents[r] = maxA
    rowDescents[r] = maxD
  }

  const colGap = node.env === "smallmatrix" ? size * 0.45
    : (node.env === "aligned" || node.env === "align" || node.env === "align*") ? size * 0.25
    : size * 0.85
  const rowGap = isSubstack ? size * 0.14
    : node.env === "smallmatrix" ? size * 0.25
    : size * 0.45

  const hasLeftBorder = node.colSeps?.[0] !== undefined && node.colSeps[0] !== "none"
  const hasRightBorder = node.colSeps?.[numCols] !== undefined && node.colSeps[numCols] !== "none"
  const outerPadX = Math.max(4, size * 0.32)
  const hasTopRule = node.rowSeps?.[0] !== undefined && node.rowSeps[0] !== "none"
  const hasBotRule = node.rowSeps?.[numRows] !== undefined && node.rowSeps[numRows] !== "none"
  const outerPadY = Math.max(3, size * 0.2)

  let innerW = hasLeftBorder ? outerPadX : 0
  const colX = new Float64Array(numCols)
  for (let c = 0; c < numCols; c++) {
    colX[c] = innerW
    innerW += colWidths[c]
    if (c + 1 < numCols) innerW += colGap
  }
  if (hasRightBorder) innerW += outerPadX

  let innerH = hasTopRule ? outerPadY : 0
  const rowBaselineY = new Float64Array(numRows)
  const rowTopY = new Float64Array(numRows)
  const rowBotY = new Float64Array(numRows)
  for (let r = 0; r < numRows; r++) {
    rowTopY[r] = innerH
    rowBaselineY[r] = innerH + rowAscents[r]
    innerH += rowAscents[r] + rowDescents[r]
    rowBotY[r] = innerH
    if (r + 1 < numRows) innerH += rowGap
  }
  if (hasBotRule) innerH += outerPadY

  // Center matrix vertically on the math axis (for substack, keep compact baseline alignment).
  const axis = axisHeightFor(size)
  const bodyAscent = isSubstack ? innerH * 0.65 : innerH * 0.5 + axis
  const bodyDescent = Math.max(0, innerH - bodyAscent)
  const ruleW = Math.max(0.9, size * 0.06)
  const overrideColor = env.color

  const bodyBox: MathBox = {
    width: innerW,
    ascent: bodyAscent,
    descent: bodyDescent,
    height: bodyAscent + bodyDescent,
    paint(canvas, x, baselineY, defaultColor) {
      const color = overrideColor ?? defaultColor
      const topY = baselineY - bodyAscent
      for (let r = 0; r < numRows; r++) {
        const y = topY + rowBaselineY[r]
        for (let c = 0; c < numCols; c++) {
          const box = cells[r][c]
          const colAlign = node.align?.[c] ?? "c"
          const dx = colAlign === "l" ? 0
            : colAlign === "r" ? colWidths[c] - box.width
            : (colWidths[c] - box.width) * 0.5
          box.paint(canvas, x + colX[c] + dx, y, color)
        }
      }

      if (node.colSeps || node.rowSeps) {
        canvas.drawVector(x - 1, topY - 1, Math.ceil(innerW + 2), Math.ceil(innerH + 2), v => {
          if (node.colSeps) {
            for (let c = 0; c <= numCols; c++) {
              const sep = node.colSeps[c]
              if (!sep || sep === "none") continue
              const sx = c === 0 ? 1 + ruleW * 0.5
                : c === numCols ? 1 + innerW - ruleW * 0.5
                : 1 + colX[c - 1] + colWidths[c - 1] + colGap * 0.5
              v.beginPath()
              v.moveTo(sx, 1)
              v.lineTo(sx, 1 + innerH)
              v.stroke(color, { width: ruleW, dash: sep === "dashed" ? [4, 3] : undefined })
            }
          }
          if (node.rowSeps) {
            for (let r = 0; r <= numRows; r++) {
              const sep = node.rowSeps[r]
              if (!sep || sep === "none") continue
              const sy = r === 0 ? 1 + ruleW * 0.5
                : r === numRows ? 1 + innerH - ruleW * 0.5
                : 1 + (rowBotY[r - 1] + rowTopY[r]) * 0.5
              v.beginPath()
              v.moveTo(1, sy)
              v.lineTo(1 + innerW, sy)
              v.stroke(color, { width: ruleW, dash: sep === "dashed" ? [4, 3] : undefined })
            }
          }
        })
      }
    },
  }

  if (!node.left && !node.right) return bodyBox
  const left = makeDelimiterBox(node.left, bodyAscent, bodyDescent, env)
  const right = makeDelimiterBox(node.right, bodyAscent, bodyDescent, env)
  const pad = Math.max(2, size * 0.16)
  const bx = left.width > 0 ? left.width + pad : 0
  const rx = bx + bodyBox.width + (right.width > 0 ? pad : 0)
  const width = rx + right.width
  const ascent = Math.max(bodyAscent, left.ascent, right.ascent)
  const descent = Math.max(bodyDescent, left.descent, right.descent)

  return {
    width,
    ascent,
    descent,
    height: ascent + descent,
    paint(canvas, x, baselineY, color) {
      left.paint(canvas, x, baselineY, color)
      bodyBox.paint(canvas, x + bx, baselineY, color)
      right.paint(canvas, x + rx, baselineY, color)
    },
  }
}

function layoutAccent(kind: MathAccentKind, bodyNode: MathNode, env: LayoutEnv): MathBox {
  const size = fontSizeFor(env)
  const body = layoutNode(bodyNode, env)
  const strokeW = Math.max(1, size * 0.07)
  const overrideColor = env.color

  if (kind === "cancel" || kind === "bcancel" || kind === "xcancel") {
    const padX = Math.max(2, size * 0.14)
    const padY = Math.max(1.5, size * 0.1)
    const width = Math.max(size * 0.4, body.width + padX * 2)
    const ascent = body.ascent + padY
    const descent = body.descent + padY
    const height = ascent + descent
    return {
      width,
      ascent,
      descent,
      height,
      paint(canvas, x, baselineY, defaultColor) {
        const color = overrideColor ?? defaultColor
        body.paint(canvas, x + padX, baselineY, color)
        canvas.drawVector(x, baselineY - ascent, Math.ceil(width + 1), Math.ceil(height + 1), v => {
          v.beginPath()
          if (kind === "cancel" || kind === "xcancel") {
            v.moveTo(1, height - 1)
            v.lineTo(width - 1, 1)
          }
          if (kind === "bcancel" || kind === "xcancel") {
            v.moveTo(1, 1)
            v.lineTo(width - 1, height - 1)
          }
          v.stroke(color, { width: Math.max(1.1, strokeW * 1.1), cap: "round" })
        })
      },
    }
  }

  if (kind === "boxed") {
    const pad = Math.max(4, size * 0.25)
    const width = body.width + pad * 2
    const ascent = body.ascent + pad
    const descent = body.descent + pad
    return {
      width,
      ascent,
      descent,
      height: ascent + descent,
      paint(canvas, x, baselineY, defaultColor) {
        const color = overrideColor ?? defaultColor
        canvas.drawVector(x, baselineY - ascent, width, ascent + descent, v => {
          v.beginPath()
          v.roundedRect(strokeW * 0.5, strokeW * 0.5, Math.max(1, width - strokeW), Math.max(1, ascent + descent - strokeW), 2)
          v.stroke(color, { width: strokeW })
        })
        body.paint(canvas, x + pad, baselineY, color)
      },
    }
  }

  if (kind === "underline" || kind === "underbrace") {
    const extra = kind === "underbrace" ? Math.max(6, size * 0.42) : Math.max(3, size * 0.2)
    const descent = body.descent + extra
    const width = Math.max(body.width, size * 0.4)
    return {
      width,
      ascent: body.ascent,
      descent,
      height: body.ascent + descent,
      paint(canvas, x, baselineY, defaultColor) {
        const color = overrideColor ?? defaultColor
        body.paint(canvas, x + (width - body.width) * 0.5, baselineY, color)
        const y0 = baselineY + body.descent + 1.5
        if (kind === "underline") {
          canvas.fillRect(x, y0, width, strokeW, color)
        } else {
          canvas.drawVector(x, y0, Math.ceil(width + 2), Math.ceil(extra + 2), v => {
            const h = extra - 2
            const mid = width * 0.5
            const c = Math.min(6, width * 0.15)
            v.beginPath()
            v.moveTo(0.5, 0.5)
            v.quadTo(0.5, h * 0.5, c, h * 0.5)
            v.lineTo(mid - c, h * 0.5)
            v.quadTo(mid, h * 0.5, mid, h)
            v.quadTo(mid, h * 0.5, mid + c, h * 0.5)
            v.lineTo(width - c, h * 0.5)
            v.quadTo(width - 0.5, h * 0.5, width - 0.5, 0.5)
            v.stroke(color, { width: strokeW, cap: "round" })
          })
        }
      },
    }
  }

  // Top accents: hat, bar, overline, vec, tilde, dot, ddot, overbrace, etc.
  const accentH = kind === "overbrace" ? Math.max(6, size * 0.42)
    : (kind === "bar" || kind === "overline") ? Math.max(3, size * 0.22)
    : Math.max(4.5, size * 0.34)
  const ascent = body.ascent + accentH
  const width = Math.max(body.width, size * 0.45)

  return {
    width,
    ascent,
    descent: body.descent,
    height: ascent + body.descent,
    paint(canvas, x, baselineY, defaultColor) {
      const color = overrideColor ?? defaultColor
      body.paint(canvas, x + (width - body.width) * 0.5, baselineY, color)
      const topY = baselineY - ascent
      const w = width
      const h = accentH

      if (kind === "bar" || kind === "overline") {
        const inset = kind === "bar" ? Math.min(2, w * 0.12) : 0
        canvas.fillRect(x + inset, topY + h * 0.35, Math.max(2, w - inset * 2), strokeW, color)
        return
      }

      canvas.drawVector(x - 1, topY - 1, Math.ceil(w + 2), Math.ceil(h + 2), v => {
        const ox = 1
        const oy = 1
        v.beginPath()
        switch (kind) {
          case "hat":
          case "widehat":
            v.moveTo(ox + 1, oy + h - 1.5)
            v.lineTo(ox + w * 0.5, oy + 1)
            v.lineTo(ox + w - 1, oy + h - 1.5)
            v.stroke(color, { width: strokeW, cap: "round", join: "round" })
            break
          case "check":
            v.moveTo(ox + 1, oy + 1)
            v.lineTo(ox + w * 0.5, oy + h - 1.5)
            v.lineTo(ox + w - 1, oy + 1)
            v.stroke(color, { width: strokeW, cap: "round", join: "round" })
            break
          case "breve":
            v.moveTo(ox + 1, oy + 1)
            v.quadTo(ox + w * 0.5, oy + h, ox + w - 1, oy + 1)
            v.stroke(color, { width: strokeW, cap: "round" })
            break
          case "tilde":
          case "widetilde":
            v.moveTo(ox + 1, oy + h * 0.65)
            v.bezierTo(ox + w * 0.3, oy + 0.5, ox + w * 0.7, oy + h, ox + w - 1, oy + h * 0.35)
            v.stroke(color, { width: strokeW, cap: "round" })
            break
          case "vec": {
            const cy = oy + h * 0.55
            const tip = ox + w - 1
            v.moveTo(ox + 1, cy)
            v.lineTo(tip, cy)
            v.moveTo(tip - 3.2, cy - 2.2)
            v.lineTo(tip, cy)
            v.lineTo(tip - 3.2, cy + 2.2)
            v.stroke(color, { width: strokeW, cap: "round", join: "round" })
            break
          }
          case "dot":
            v.circle(ox + w * 0.5, oy + h * 0.5, Math.max(1.1, strokeW * 0.9))
            v.fill(color)
            break
          case "ddot": {
            const r = Math.max(1.1, strokeW * 0.85)
            const gap = Math.max(2.4, r * 2.2)
            v.circle(ox + w * 0.5 - gap * 0.5, oy + h * 0.5, r)
            v.circle(ox + w * 0.5 + gap * 0.5, oy + h * 0.5, r)
            v.fill(color)
            break
          }
          case "acute":
            v.moveTo(ox + w * 0.35, oy + h - 1.5)
            v.lineTo(ox + w * 0.7, oy + 1)
            v.stroke(color, { width: strokeW, cap: "round" })
            break
          case "grave":
            v.moveTo(ox + w * 0.65, oy + h - 1.5)
            v.lineTo(ox + w * 0.3, oy + 1)
            v.stroke(color, { width: strokeW, cap: "round" })
            break
          case "overbrace": {
            const mid = ox + w * 0.5
            const c = Math.min(6, w * 0.15)
            v.moveTo(ox + 0.5, oy + h - 0.5)
            v.quadTo(ox + 0.5, oy + h * 0.5, ox + c, oy + h * 0.5)
            v.lineTo(mid - c, oy + h * 0.5)
            v.quadTo(mid, oy + h * 0.5, mid, oy + 0.5)
            v.quadTo(mid, oy + h * 0.5, mid + c, oy + h * 0.5)
            v.lineTo(ox + w - c, oy + h * 0.5)
            v.quadTo(ox + w - 0.5, oy + h * 0.5, ox + w - 0.5, oy + h - 0.5)
            v.stroke(color, { width: strokeW, cap: "round" })
            break
          }
        }
      })
    },
  }
}

function layoutNode(node: MathNode, env: LayoutEnv): MathBox {
  const size = fontSizeFor(env)
  switch (node.type) {
    case "row":
      return layoutRow(node.children, env)
    case "ord": {
      const text = mapAlphabet(node.text, env.variant)
      const font = makeFont(env, size, Boolean(node.italic))
      return makeGlyphBox(text, font, size, env.measureText, env.color)
    }
    case "op": {
      const font = makeFont({ ...env, variant: "rm" }, size, false)
      return makeGlyphBox(node.text, font, size, env.measureText, env.color)
    }
    case "bigop":
      return layoutBigOp(node, env)
    case "script":
      return layoutScript(node, env)
    case "stack":
      return layoutStack(node, env)
    case "xarrow":
      return layoutExtensibleArrow(node, env)
    case "frac":
      return layoutFrac(node, env)
    case "sqrt":
      return layoutSqrt(node, env)
    case "delim":
      return layoutDelim(node, env)
    case "matrix":
      return layoutMatrix(node, env)
    case "accent":
      return layoutAccent(node.kind, node.body, env)
    case "style":
      return layoutNode(node.body, { ...env, variant: node.variant })
    case "color": {
      const resolved = resolveMathColor(node.color)
      return layoutNode(node.body, resolved ? { ...env, color: resolved } : env)
    }
    case "space": {
      const width = Math.max(0, node.em * size)
      return { width, ascent: 0, descent: 0, height: 0, paint() {} }
    }
    case "phantom": {
      const inner = layoutNode(node.body, env)
      return { width: inner.width, ascent: inner.ascent, descent: inner.descent, height: inner.height, paint() {} }
    }
    case "tag": {
      const labelNode: MathNode = node.starred
        ? node.label
        : { type: "row", children: [{ type: "op", text: "(", kind: "open" }, node.label, { type: "op", text: ")", kind: "close" }] }
      const inner = layoutNode(labelNode, { ...env, variant: "rm" })
      const lead = Math.max(12, size * 1.2)
      return {
        width: lead + inner.width,
        ascent: inner.ascent,
        descent: inner.descent,
        height: inner.height,
        paint(canvas, x, baselineY, color) {
          inner.paint(canvas, x + lead, baselineY, color)
        },
      }
    }
  }
}

/**
 * Compute a deterministic 2D TeX box layout for a parsed `MathNode`.
 * All returned dimensions are strictly finite and non-negative.
 */
export function layoutMath(
  ast: MathNode,
  measureText: MathTextMeasurer,
  options: MathLayoutOptions = {},
): MathBox {
  const baseSize = Math.max(8, options.fontSize ?? 15)
  const env: LayoutEnv = {
    baseSize,
    style: options.display ? "display" : "text",
    serifFamily: options.serifFamily ?? DEFAULT_SERIF,
    sansFamily: options.sansFamily ?? DEFAULT_SANS,
    monoFamily: options.monoFamily ?? DEFAULT_MONO,
    measureText,
  }
  const box = layoutNode(ast, env)
  const width = Number.isFinite(box.width) && box.width >= 0 ? box.width : 0
  const ascent = Number.isFinite(box.ascent) && box.ascent >= 0 ? box.ascent : baseSize * 0.8
  const descent = Number.isFinite(box.descent) && box.descent >= 0 ? box.descent : baseSize * 0.24
  return {
    width,
    ascent,
    descent,
    height: ascent + descent,
    paint: box.paint,
  }
}

// ---------------------------------------------------------------------------
// Inline Math Flat Projection (for crisp inline Paragraph runs when 2D box isn't required)
// ---------------------------------------------------------------------------
function tryMapScriptChars(node: MathNode, table: Readonly<Record<string, string>>): string | null {
  if (node.type === "ord" || node.type === "op") {
    let out = ""
    for (const ch of node.text) {
      const mapped = table[ch]
      if (!mapped) return null
      out += mapped
    }
    return out
  }
  if (node.type === "row") {
    let out = ""
    for (let i = 0; i < node.children.length; i++) {
      const part = tryMapScriptChars(node.children[i], table)
      if (part === null) return null
      out += part
    }
    return out
  }
  if (node.type === "style" && (node.variant === "rm" || node.variant === "text")) {
    return tryMapScriptChars(node.body, table)
  }
  return null
}

/**
 * Determine whether an inline `$...$` expression can be projected losslessly into flat
 * `Paragraph` `TextRun`s (preserving native line wrapping & cross-block selection),
 * or requires 2D GPU box rendering (`\frac`, `\sqrt`, matrices, complex scripts, accents).
 */
export function projectInlineMath(ast: MathNode): InlineMathProjection {
  const runs: InlineMathRun[] = []

  const push = (text: string, italic = false, bold = false, mono = false) => {
    if (!text) return
    const last = runs[runs.length - 1]
    if (last && Boolean(last.italic) === italic && Boolean(last.bold) === bold && Boolean(last.mono) === mono) {
      runs[runs.length - 1] = { ...last, text: last.text + text }
    } else {
      runs.push({ text, italic, bold, mono })
    }
  }

  function visit(node: MathNode, variant?: MathFontVariant): boolean {
    switch (node.type) {
      case "row":
        for (let i = 0; i < node.children.length; i++) {
          const child = node.children[i]
          const prev = i > 0 ? node.children[i - 1] : undefined
          const next = i + 1 < node.children.length ? node.children[i + 1] : undefined
          const isUnary =
            child.type === "op" &&
            child.kind === "bin" &&
            (child.text === "+" || child.text === "−" || child.text === "±") &&
            (prev === undefined || (prev.type === "op" && prev.kind !== "close"))

          if (i > 0 && !isUnary && child.type === "op" && (child.kind === "bin" || child.kind === "rel")) {
            push(" ")
          }
          if (!visit(child, variant)) return false
          if (next && !isUnary && child.type === "op" && (child.kind === "bin" || child.kind === "rel" || child.kind === "punct")) {
            push(" ")
          }
        }
        return true

      case "ord": {
        const mapped = mapAlphabet(node.text, variant)
        const italic = variant === "it" ? true
          : variant === "rm" || variant === "bf" || variant === "sf" || variant === "tt" || variant === "text" || variant === "bb" || variant === "cal" || variant === "frak"
            ? false
            : Boolean(node.italic)
        push(mapped, italic, variant === "bf", variant === "tt")
        return true
      }

      case "op":
        push(node.text, false, variant === "bf", variant === "tt")
        return true

      case "bigop":
        if (node.textOp) {
          push(node.symbol, false, false, false)
          return true
        }
        return false

      case "script": {
        if (node.base.type === "bigop" && !node.base.textOp) return false
        const supText = node.sup ? tryMapScriptChars(node.sup, UNICODE_SUPERSCRIPT) : ""
        const subText = node.sub ? tryMapScriptChars(node.sub, UNICODE_SUBSCRIPT) : ""
        if (supText === null || subText === null) return false
        if (!visit(node.base, variant)) return false
        if (subText) push(subText, false, false, false)
        if (supText) push(supText, false, false, false)
        return true
      }

      case "style":
        return visit(node.body, node.variant)

      case "space":
        if (node.em >= 0.15) push(" ")
        return true

      case "frac":
      case "sqrt":
      case "delim":
      case "matrix":
      case "accent":
      case "color":
      case "phantom":
      case "stack":
      case "xarrow":
      case "tag":
        return false
    }
  }

  return visit(ast) ? { kind: "flat", runs } : { kind: "box" }
}
