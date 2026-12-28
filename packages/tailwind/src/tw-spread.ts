import type { ImportDeclaration, JSXElement, Node, ObjectExpression } from "@babel/types"
import type MagicString from "magic-string"
import {
  isCompiledVarRef, mergeTwHostProps,
  TW_BOX_EXTRA, TW_BOX_GAP, TW_BOX_HEIGHT, TW_BOX_PAD_ALL, TW_BOX_PAD_B, TW_BOX_PAD_L, TW_BOX_PAD_R, TW_BOX_PAD_T,
  TW_BOX_STYLE, TW_BOX_WIDTH, TW_STYLE_BORDER_COLOR, TW_STYLE_BORDER_WIDTH, TW_STYLE_EXTRA, TW_STYLE_FILL,
  TW_STYLE_RADIUS,
} from "@sunglint/ui/internal/class-token"
import type { CompiledAppearance, CompiledComponentClass, StyleTarget } from "./compiler.ts"

const uiPackage = "@sunglint/ui"

type Element = JSXElement
type OpeningAttribute = Element["openingElement"]["attributes"][number]
type Attribute = Extract<OpeningAttribute, { type: "JSXAttribute" }>

export interface ImportedBinding {
  declaration: ImportDeclaration
  specifier: ImportDeclaration["specifiers"][number]
}

const targets = new Map<string, StyleTarget>([
  ["Rect", "rect"], ["Image", "image"], ["Svg", "image"], ["Video", "image"],
  ["Canvas", "layers"], ["CanvasLayer", "rect"],
  ["Row", "stack"], ["Col", "stack"], ["Collapse", "stack"],
  ["Layers", "layers"], ["Grid", "grid"], ["GridCell", "grid-cell"],
  ["Layout", "layout"], ["ScrollView", "scroll"], ["LazyList", "scroll"],
  ["Text", "text"], ["Paragraph", "text"],
])

export function resolveHostTarget(element: Element, binding: (local: string) => ImportedBinding | undefined): StyleTarget | undefined {
  const { name } = element.openingElement
  const identifier = name.type === "JSXIdentifier" && !/^[a-z]/.test(name.name) ? name
    : name.type === "JSXMemberExpression" && name.object.type === "JSXIdentifier" ? name.object : undefined
  if (!identifier) return
  const imported = binding(identifier.name)
  if (!imported || imported.declaration.source.value !== uiPackage) return
  const { specifier } = imported
  if (name.type === "JSXMemberExpression" && specifier.type === "ImportNamespaceSpecifier") {
    return targets.get(name.property.name)
  }
  if (name.type === "JSXIdentifier" && specifier.type === "ImportSpecifier") {
    const original = specifier.imported
    return targets.get(original.type === "Identifier" ? original.name : original.value)
  }
}

export interface EmitHelpers {
  readVariant(): string
  twTok(): string
  twBox(): string
  twStyle(): string
}

function containsVarRef(value: unknown): boolean {
  if (isCompiledVarRef(value)) return true
  if (Array.isArray(value)) return value.some(containsVarRef)
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) if (containsVarRef(v)) return true
  }
  return false
}

function isPlainBorderObj(value: unknown): value is { width?: unknown; color?: unknown } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length === 0) return false
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    if (k !== "width" && k !== "color") return false
    if (containsVarRef((value as Record<string, unknown>)[k])) return false
  }
  return true
}

function isPlainPaddingEdges(
  value: unknown,
): value is { top?: number; right?: number; bottom?: number; left?: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length === 0) return false
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    if (k !== "top" && k !== "right" && k !== "bottom" && k !== "left") return false
    const edge = (value as Record<string, unknown>)[k]
    if (typeof edge !== "number" || !Number.isFinite(edge)) return false
  }
  return true
}

const twStyleDefaults = ["", "void 0", "void 0", "void 0", "void 0", "null"]
const twBoxDefaults = ["", "null", "0", "0", "0", "0", "void 0", "void 0", "void 0", "null"]

function emitStructuredStyle(style: Record<string, unknown>, helpers: EmitHelpers): string | undefined {
  const hasPaintEffect = style.paintEffect !== undefined
  let sMask = 0
  let sFill: unknown
  let sRadius: unknown
  let sBw: unknown
  let sBc: unknown
  let sExtra: Record<string, unknown> | undefined

  for (const [k, v] of Object.entries(style)) {
    if (v === undefined) continue
    if (k === "fill" && !hasPaintEffect && !containsVarRef(v)) {
      sMask |= TW_STYLE_FILL
      sFill = v
    } else if (k === "radius" && !containsVarRef(v)) {
      sMask |= TW_STYLE_RADIUS
      sRadius = v
    } else if (k === "border" && isPlainBorderObj(v)) {
      if (v.width !== undefined) { sMask |= TW_STYLE_BORDER_WIDTH; sBw = v.width }
      if (v.color !== undefined) { sMask |= TW_STYLE_BORDER_COLOR; sBc = v.color }
    } else {
      ;(sExtra ??= {})[k] = v
    }
  }
  if (sMask === 0) return undefined
  if (sExtra) sMask |= TW_STYLE_EXTRA

  const args = [
    String(sMask),
    (sMask & TW_STYLE_FILL) !== 0 ? emitValue(sFill) : "void 0",
    (sMask & TW_STYLE_RADIUS) !== 0 ? emitValue(sRadius) : "void 0",
    (sMask & TW_STYLE_BORDER_WIDTH) !== 0 ? emitValue(sBw) : "void 0",
    (sMask & TW_STYLE_BORDER_COLOR) !== 0 ? emitValue(sBc) : "void 0",
    sExtra ? emitValue(sExtra) : "null",
  ]
  while (args.length > 1 && args[args.length - 1] === twStyleDefaults[args.length - 1]) args.pop()
  return `${helpers.twStyle()}(${args.join(",")})`
}

function emitStructuredBox(appearance: CompiledAppearance, helpers: EmitHelpers): string {
  let bMask = 0
  let styleExpr: string | undefined
  let padT = 0
  let padR = 0
  let padB = 0
  let padL = 0
  let gap: unknown
  let width: unknown
  let height: unknown
  let bExtra: Record<string, unknown> | undefined

  for (const [k, v] of Object.entries(appearance)) {
    if (v === undefined) continue
    if (k === "style" && v && typeof v === "object" && !Array.isArray(v)) {
      const emitted = emitStructuredStyle(v as Record<string, unknown>, helpers)
      if (emitted) {
        bMask |= TW_BOX_STYLE
        styleExpr = emitted
      } else {
        ;(bExtra ??= {})[k] = v
      }
    } else if (k === "padding") {
      if (typeof v === "number" && Number.isFinite(v)) {
        bMask |= TW_BOX_PAD_ALL
        padT = v
      } else if (isPlainPaddingEdges(v)) {
        if (v.top !== undefined) { bMask |= TW_BOX_PAD_T; padT = v.top }
        if (v.right !== undefined) { bMask |= TW_BOX_PAD_R; padR = v.right }
        if (v.bottom !== undefined) { bMask |= TW_BOX_PAD_B; padB = v.bottom }
        if (v.left !== undefined) { bMask |= TW_BOX_PAD_L; padL = v.left }
      } else {
        ;(bExtra ??= {})[k] = v
      }
    } else if (k === "gap" && !containsVarRef(v)) {
      bMask |= TW_BOX_GAP
      gap = v
    } else if (k === "width" && !containsVarRef(v)) {
      bMask |= TW_BOX_WIDTH
      width = v
    } else if (k === "height" && !containsVarRef(v)) {
      bMask |= TW_BOX_HEIGHT
      height = v
    } else {
      ;(bExtra ??= {})[k] = v
    }
  }

  if (bMask === 0) return emitValue(appearance)
  if (bExtra) bMask |= TW_BOX_EXTRA

  const args = [
    String(bMask),
    styleExpr ?? "null",
    String(padT),
    String(padR),
    String(padB),
    String(padL),
    (bMask & TW_BOX_GAP) !== 0 ? emitValue(gap) : "void 0",
    (bMask & TW_BOX_WIDTH) !== 0 ? emitValue(width) : "void 0",
    (bMask & TW_BOX_HEIGHT) !== 0 ? emitValue(height) : "void 0",
    bExtra ? emitValue(bExtra) : "null",
  ]
  while (args.length > 1 && args[args.length - 1] === twBoxDefaults[args.length - 1]) args.pop()
  return `${helpers.twBox()}(${args.join(",")})`
}

/** Emit a compiled `CompiledAppearance` as a structured `TwBox` patch (or reactive branch IIFE when variants exist). */
export function emitCompiledAppearance(
  appearance: CompiledAppearance,
  helpers: EmitHelpers,
  isBox = false,
): string {
  const { variants } = appearance
  if (variants) {
    const last = variants.styles.length - 1
    return `(() => {switch (${helpers.readVariant()}(${emitValue(variants.widths)},${variants.dark})){\n` +
      variants.styles.map((style, branch) =>
        `${branch === last ? "default" : `case ${branch}`}: return ${isBox ? emitStructuredBox(style, helpers) : emitValue(style)};\n`,
      ).join("") + `}})()`
  }
  return isBox ? emitStructuredBox(appearance, helpers) : emitValue(appearance)
}

/** Emit a monomorphic dual-channel `TwClassToken` (`twTok(box?, text?)`) for `class` / `cn(...)`. */
export function emitComponentClassToken(
  compiled: CompiledComponentClass,
  helpers: EmitHelpers,
): string {
  const emitChannel = (appearance: CompiledAppearance | undefined, isBox: boolean): string | undefined => {
    if (!appearance) return undefined
    const value = emitCompiledAppearance(appearance, helpers, isBox)
    return `${appearance.variants ? "()=>" : ""}${value}`
  }
  const boxExpr = emitChannel(compiled.box, true)
  const textExpr = emitChannel(compiled.text, false)
  if (textExpr !== undefined) return `${helpers.twTok()}(${boxExpr ?? "void 0"},${textExpr})`
  if (boxExpr !== undefined) return `${helpers.twTok()}(${boxExpr})`
  return `${helpers.twTok()}()`
}

function emitValue(value: unknown): string {
  if (value === Infinity) return "(1/0)"
  if (Array.isArray(value)) return `[${value.map(entry => emitValue(entry)).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.entries(value).map(([key, entry]) => `${JSON.stringify(key)}:${emitValue(entry)}`).join(",")}}`
  }
  return JSON.stringify(value)
}

// Only data literals may move into the compile-time fold. Getters, calls and spreads keep their evaluation order.
function literal(node: Node): unknown {
  switch (node.type) {
    case "StringLiteral": case "NumericLiteral": case "BooleanLiteral": return node.value
    case "NullLiteral": return null
    case "UnaryExpression":
      if (node.operator === "-" && node.argument.type === "NumericLiteral") return -node.argument.value
      return
    case "ArrayExpression": {
      const items = node.elements.map(item => item ? literal(item) : undefined)
      return items.includes(undefined) ? undefined : items
    }
    case "ObjectExpression": {
      const fields: Record<string, unknown> = {}
      for (const prop of node.properties) {
        if (prop.type !== "ObjectProperty" || prop.computed) return
        const key = prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "StringLiteral" ? prop.key.value : undefined
        if (!key || key === "__proto__") return
        const value = literal(prop.value)
        if (value === undefined) return
        fields[key] = value
      }
      return fields
    }
  }
}

const deepMergedStyleKeys = new Set([
  "__shadows", "shadow", "transform", "ring",
  "border", "borderTop", "borderRight", "borderBottom", "borderLeft",
  "hover", "pressed", "active", "focused", "focus", "focusVisible", "disabled",
])

function extractDynamicStyleEntries(
  expr: Node,
  source: MagicString,
): { key: string; code: string }[] | undefined {
  if (expr.type !== "ObjectExpression") return undefined
  const entries = new Map<string, string>()
  for (const prop of (expr as ObjectExpression).properties) {
    if (prop.type !== "ObjectProperty" || prop.computed) return undefined
    const key = prop.key.type === "Identifier" ? prop.key.name
      : prop.key.type === "StringLiteral" ? prop.key.value
      : prop.key.type === "NumericLiteral" ? String(prop.key.value)
      : undefined
    if (!key || key === "__proto__") return undefined
    entries.delete(key)
    entries.set(key, source.slice(prop.value.start!, prop.value.end!))
  }
  return [...entries.entries()].map(([key, code]) => ({ key, code }))
}

function emitSerializedValue(value: unknown): string {
  return value === undefined ? "undefined" : emitValue(value)
}

function styleKeyConflictsDeepMerge(
  key: string,
  classStyle: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (!classStyle || !deepMergedStyleKeys.has(key)) return false
  if (key in classStyle) return true
  if (key === "shadow" && "__shadows" in classStyle) return true
  return false
}

/** Fold only writers that overlap the class. Disjoint dynamic props (and non-deep-colliding `style={{ ... }}` sub-fields) keep their own Setup-once bindings. */
export function emitStaticClass(
  source: MagicString,
  attrs: readonly OpeningAttribute[],
  attr: Attribute,
  patches: readonly CompiledAppearance[],
  isText: boolean,
): boolean {
  const affected = new Set<string>()
  for (const patch of patches) {
    for (const name of Object.keys(patch)) affected.add(name)
    if (patch.padding !== undefined) { affected.add("paddingX"); affected.add("paddingY") }
    if (patch.__font) affected.add("font")
  }
  const replaced: Attribute[] = []
  const segments: unknown[] = []
  let dynamicStyle: { afterClass: boolean; entries: { key: string; code: string }[] } | undefined
  let sawClass = false
  for (const other of attrs) {
    if (other === attr) { sawClass = true; segments.push(...patches); continue }
    if (other.type !== "JSXAttribute" || other.name.type !== "JSXIdentifier") continue
    const name = other.name.name
    if (!affected.has(name)) continue
    const raw = other.value
    const value = !raw ? true : literal(raw.type === "JSXExpressionContainer" ? raw.expression : raw)
    if (value !== undefined) {
      segments.push({ [name]: value })
      replaced.push(other)
      continue
    }
    if (name === "style" && !dynamicStyle && raw?.type === "JSXExpressionContainer") {
      const entries = extractDynamicStyleEntries(raw.expression, source)
      if (entries) {
        dynamicStyle = { afterClass: sawClass, entries }
        replaced.push(other)
        continue
      }
    }
    return false
  }
  const props = mergeTwHostProps(segments, isText)
  const fields: string[] = []
  for (const [name, value] of Object.entries(props)) {
    if (name === "style" && dynamicStyle) continue
    fields.push(`${name}={${emitValue(value)}}`)
  }
  if (dynamicStyle) {
    const baseStyle = (props.style && typeof props.style === "object" ? props.style : undefined) as Record<string, unknown> | undefined
    const dynKeys = new Set(dynamicStyle.entries.map(e => e.key))
    for (const { key } of dynamicStyle.entries) {
      if (styleKeyConflictsDeepMerge(key, baseStyle)) return false
      // Preserve exact evaluation order if an earlier dynamic style key would be shadowed by `class`.
      if (!dynamicStyle.afterClass && baseStyle && key in baseStyle) return false
    }
    const styleEntries: string[] = []
    if (dynamicStyle.afterClass) {
      if (baseStyle) {
        for (const [k, v] of Object.entries(baseStyle)) {
          if (!dynKeys.has(k)) styleEntries.push(`${JSON.stringify(k)}:${emitValue(v)}`)
        }
      }
      for (const { key, code } of dynamicStyle.entries) {
        styleEntries.push(`${JSON.stringify(key)}:(${code})`)
      }
    } else {
      for (const { key, code } of dynamicStyle.entries) {
        styleEntries.push(`${JSON.stringify(key)}:(${code})`)
      }
      if (baseStyle) {
        for (const [k, v] of Object.entries(baseStyle)) {
          styleEntries.push(`${JSON.stringify(k)}:${emitValue(v)}`)
        }
      }
    }
    fields.push(`style={{${styleEntries.join(",")}}}`)
  }
  for (const other of replaced) source.remove(other.start!, other.end!)
  if (fields.length) source.overwrite(attr.start!, attr.end!, fields.join(" "))
  else source.remove(attr.start!, attr.end!)
  return true
}

/**
 * Shared branch-splitting helper: decomposes a finite set of compile-time `CompiledAppearance[]` branches
 * (either `dark:`/responsive variants or conditional literal Tailwind classes) into static invariant JSX props
 * plus at most ONE reactive branch expression, eliminating `_mergeTwHostProps` and preserving `_$template`
 * eligibility and integer slot bindings (`_$bindSlot`).
 */
function emitSplitBranchStaticClass(
  source: MagicString,
  attrs: readonly OpeningAttribute[],
  attr: Attribute,
  branchPatches: readonly (readonly CompiledAppearance[])[],
  isText: boolean,
  allowZeroVarying: boolean,
  emitBranchExpr: (values: readonly unknown[]) => string,
): boolean {
  if (branchPatches.length === 0) return false

  const affected = new Set<string>()
  for (const patches of branchPatches) {
    for (const branch of patches) {
      for (const name of Object.keys(branch)) affected.add(name)
      if (branch.padding !== undefined) { affected.add("paddingX"); affected.add("paddingY") }
      if (branch.__font) affected.add("font")
    }
  }

  const replaced: Attribute[] = []
  const beforeSegments: Record<string, unknown>[] = []
  const afterSegments: Record<string, unknown>[] = []
  let dynamicStyle: { afterClass: boolean; entries: { key: string; code: string }[] } | undefined
  let sawClass = false

  for (const other of attrs) {
    if (other === attr) { sawClass = true; continue }
    if (other.type !== "JSXAttribute" || other.name.type !== "JSXIdentifier") continue
    const name = other.name.name
    if (!affected.has(name)) continue
    const raw = other.value
    const value = !raw ? true : literal(raw.type === "JSXExpressionContainer" ? raw.expression : raw)
    if (value !== undefined) {
      ;(sawClass ? afterSegments : beforeSegments).push({ [name]: value })
      replaced.push(other)
      continue
    }
    if (name === "style" && !dynamicStyle && raw?.type === "JSXExpressionContainer") {
      const entries = extractDynamicStyleEntries(raw.expression, source)
      if (entries) {
        dynamicStyle = { afterClass: sawClass, entries }
        replaced.push(other)
        continue
      }
    }
    return false
  }

  const branchProps = branchPatches.map(patches =>
    mergeTwHostProps([...beforeSegments, ...patches, ...afterSegments], isText),
  )

  const topKeys = new Set<string>()
  for (const bp of branchProps) for (const k of Object.keys(bp)) topKeys.add(k)

  const staticFields: [string, unknown][] = []
  const staticStyleFields: [string, unknown][] = []
  const varying: { kind: "prop" | "style"; key: string; values: unknown[] }[] = []

  for (const k of topKeys) {
    const first = emitSerializedValue(branchProps[0][k])
    let same = true
    for (let i = 1; i < branchProps.length; i++) {
      if (emitSerializedValue(branchProps[i][k]) !== first) { same = false; break }
    }
    if (same) {
      if (k === "style" && branchProps[0][k] && typeof branchProps[0][k] === "object") {
        for (const [sk, sv] of Object.entries(branchProps[0][k] as Record<string, unknown>)) {
          staticStyleFields.push([sk, sv])
        }
      } else {
        staticFields.push([k, branchProps[0][k]])
      }
      continue
    }
    if (k === "style") {
      const styleKeys = new Set<string>()
      for (const bp of branchProps) {
        const s = bp.style
        if (s !== undefined && (typeof s !== "object" || s === null || Array.isArray(s))) return false
        if (s) for (const sk of Object.keys(s as Record<string, unknown>)) styleKeys.add(sk)
      }
      for (const sk of styleKeys) {
        const firstS = emitSerializedValue((branchProps[0].style as Record<string, unknown> | undefined)?.[sk])
        let sameS = true
        for (let i = 1; i < branchProps.length; i++) {
          if (emitSerializedValue((branchProps[i].style as Record<string, unknown> | undefined)?.[sk]) !== firstS) {
            sameS = false
            break
          }
        }
        if (sameS) {
          staticStyleFields.push([sk, (branchProps[0].style as Record<string, unknown> | undefined)?.[sk]])
        } else {
          varying.push({
            kind: "style",
            key: sk,
            values: branchProps.map(bp => (bp.style as Record<string, unknown> | undefined)?.[sk]),
          })
        }
      }
    } else {
      varying.push({ kind: "prop", key: k, values: branchProps.map(bp => bp[k]) })
    }
  }

  // Keep single-evaluation parity: only split when at most 1 field varies (and require >= 1 when condition may have side effects).
  if (varying.length > 1 || (!allowZeroVarying && varying.length === 0)) return false

  if (dynamicStyle) {
    const varyingStyleKey = varying[0]?.kind === "style" ? varying[0].key : undefined
    for (const { key } of dynamicStyle.entries) {
      if (key === varyingStyleKey) return false
      for (const bp of branchProps) {
        const bs = bp.style as Record<string, unknown> | undefined
        if (styleKeyConflictsDeepMerge(key, bs)) return false
        if (!dynamicStyle.afterClass && bs && key in bs) return false
      }
    }
  }

  const fields: string[] = []
  for (const [k, v] of staticFields) {
    if (v !== undefined) fields.push(`${k}={${emitValue(v)}}`)
  }
  if (varying[0]?.kind === "prop") {
    fields.push(`${varying[0].key}={${emitBranchExpr(varying[0].values)}}`)
  }

  const hasStyle = staticStyleFields.length > 0 || varying[0]?.kind === "style" || Boolean(dynamicStyle)
  if (hasStyle) {
    const dynKeys = new Set(dynamicStyle?.entries.map(e => e.key) ?? [])
    const styleEntries: string[] = []
    if (dynamicStyle && !dynamicStyle.afterClass) {
      for (const { key, code } of dynamicStyle.entries) styleEntries.push(`${JSON.stringify(key)}:(${code})`)
    }
    for (const [sk, sv] of staticStyleFields) {
      if (sv !== undefined && !(dynamicStyle?.afterClass && dynKeys.has(sk))) {
        styleEntries.push(`${JSON.stringify(sk)}:${emitValue(sv)}`)
      }
    }
    if (varying[0]?.kind === "style") {
      styleEntries.push(`${JSON.stringify(varying[0].key)}:${emitBranchExpr(varying[0].values)}`)
    }
    if (dynamicStyle && dynamicStyle.afterClass) {
      for (const { key, code } of dynamicStyle.entries) styleEntries.push(`${JSON.stringify(key)}:(${code})`)
    }
    if (styleEntries.length > 0) fields.push(`style={{${styleEntries.join(",")}}}`)
  }

  for (const other of replaced) source.remove(other.start!, other.end!)
  if (fields.length) source.overwrite(attr.start!, attr.end!, fields.join(" "))
  else source.remove(attr.start!, attr.end!)
  return true
}

/**
 * Split a static `class="..."` with `dark:` / responsive variants into static invariant JSX props
 * plus at most ONE reactive variant switch expression (preserving single `readTwVariant` call per host
 * while keeping the element eligible for `_$template` and avoiding `createSpreadHost`).
 */
export function emitVariantStaticClass(
  source: MagicString,
  attrs: readonly OpeningAttribute[],
  attr: Attribute,
  patch: CompiledAppearance,
  isText: boolean,
  helpers: EmitHelpers,
): boolean {
  const { variants } = patch
  if (!variants || variants.styles.length === 0) return false
  return emitSplitBranchStaticClass(
    source,
    attrs,
    attr,
    variants.styles.map(style => [style]),
    isText,
    true,
    values => {
      const last = values.length - 1
      return `(() => {switch (${helpers.readVariant()}(${emitValue(variants.widths)},${variants.dark})){\n` +
        values.map((v, branch) => `${branch === last ? "default" : `case ${branch}`}: return ${emitSerializedValue(v)};\n`).join("") + `}})()`
    },
  )
}

/**
 * Split a conditional static Tailwind expression (`cond ? "a" : "b"` or `cond && "a"`, optionally wrapped
 * in static `cn(...)` siblings) into static invariant props plus ONE conditional field expression,
 * completely eliminating `_mergeTwHostProps` / `createTwHost` and enabling direct `bindSlot` lowering.
 */
export function emitConditionalStaticClass(
  source: MagicString,
  attrs: readonly OpeningAttribute[],
  attr: Attribute,
  testCode: string,
  truePatches: readonly CompiledAppearance[],
  falsePatches: readonly CompiledAppearance[],
  isText: boolean,
): boolean {
  return emitSplitBranchStaticClass(
    source,
    attrs,
    attr,
    [truePatches, falsePatches],
    isText,
    false,
    ([whenTrue, whenFalse]) => `((${testCode})?(${emitSerializedValue(whenTrue)}):(${emitSerializedValue(whenFalse)}))`,
  )
}
