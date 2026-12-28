import { parse } from "@babel/parser"
import type * as t from "@babel/types"
import MagicString from "magic-string"
import { significantChildren, unwrapExpression, visitChildren, walkScoped } from "@sunglint/tailwind/internal/ast-walk"
import {
  BORDER_EDGE_IDS, CAP_COLD_PAINT, capOfHostKind, capOfHostPropKey, capOfStyleKey,
  hostPrimitives, inlineTextFields, isContainerHostKind, isTextHost, slotOfHostProp, slotOfStyleField,
  STATE_STYLE_IDS, type HostKind,
} from "@sunglint/ui/internal/host-primitives"
import { KeyedReads } from "./keyed-reads.ts"
import { KNOWN_PURE_RUNTIME_EXPORTS, StaticScopeAnalyzer, type TemplateHoistTier } from "./static-analysis.ts"

export const defaultFineRuntime = "@sunglint/ui"
export const defaultCompilerRuntime = "@sunglint/ui/compiler-runtime"

const hostKinds = new Map<string, HostKind>(Object.entries(hostPrimitives))

export interface SolidCompileOptions {
  /** Module specifier providing Setup-once primitives in source imports and `@jsxImportSource` (defaults to `@sunglint/ui`). */
  runtimeModule?: string
  /** Module specifier imported by generated helper calls (defaults to `${runtimeModule}/compiler-runtime`). */
  helperModule?: string
  /**
   * If true, only compile files that import from `runtimeModule` or set its `@jsxImportSource`. Defaults to false:
   * `@sunglint/ui` is the only JSX runtime, so a file that only renders other components still needs getter props and
   * lazy children. Files that name another `@jsxImportSource` are always left alone.
   */
  requireRuntimeImport?: boolean
  /**
   * Hoist multi-node static host subtrees (`>= 2` nodes without spreads or dynamic class props) into module-level
   * compiled SoA subtree templates (`_$template` + `_$instantiate`). Defaults to true.
   */
  hoistTemplates?: boolean
}

export interface SolidCompileResult {
  code: string
  map: ReturnType<MagicString["generateMap"]>
  transformed: number
}

interface CompileContext {
  readonly keyed?: KeyedReads
  readonly analysis: StaticScopeAnalyzer
  readonly source: string
  readonly usedNames: ReadonlySet<string>
  readonly containsEdits: ReadonlySet<t.Node>
  readonly storeFields: ReadonlyMap<t.Node, string>
  readonly resolvedHosts: ReadonlyMap<t.JSXElement, HostKind>
  readonly resolvedGuardComponents: ReadonlySet<t.JSXElement>
  readonly twMergeLocals: ReadonlySet<string>
  readonly helperAliases: Map<string, string>
  readonly hoistTemplates: boolean
  readonly hoistedTemplates: string[]
  readonly hoistedConsts: string[]
  nextTemplateId: number
  nextConstId: number
  nextUntrackedId: number
  nextTreeId: number
  nextId: number
  transformed: number
}

function useHelper(ctx: CompileContext, name: string): string {
  const existing = ctx.helperAliases.get(name)
  if (existing) return existing
  let alias = `_$${name}`
  let suffix = 1
  while (ctx.usedNames.has(alias)) alias = `_$${name}$${suffix++}`
  ctx.helperAliases.set(name, alias)
  return alias
}

function freshEl(ctx: CompileContext): string {
  let name = `_el${ctx.nextId++}`
  while (ctx.usedNames.has(name)) name = `_el${ctx.nextId++}`
  return name
}

function freshTemplateVar(ctx: CompileContext): string {
  let name = `_$t${ctx.nextTemplateId++}`
  while (ctx.usedNames.has(name)) name = `_$t${ctx.nextTemplateId++}`
  return name
}

function freshConstVar(ctx: CompileContext): string {
  let name = `_$c${ctx.nextConstId++}`
  while (ctx.usedNames.has(name)) name = `_$c${ctx.nextConstId++}`
  return name
}

function freshTreeVar(ctx: CompileContext): string {
  let name = `_t${ctx.nextTreeId++}`
  while (ctx.usedNames.has(name)) name = `_t${ctx.nextTreeId++}`
  return name
}

function freshUntrackedVar(ctx: CompileContext): string {
  let name = `_u${ctx.nextUntrackedId++}`
  while (ctx.usedNames.has(name)) name = `_u${ctx.nextUntrackedId++}`
  return name
}

type PendingStmt =
  | { readonly kind: "raw"; readonly code: string }
  | {
      readonly kind: "bindProp" | "bindStyle"
      readonly target: string
      readonly key: string
      readonly code: string
      readonly sig: string | undefined
    }
  | {
      readonly kind: "bindSlot"
      readonly target: string
      readonly slot: number
      readonly code: string
      readonly sig: string | undefined
    }
  | {
      readonly kind: "bindCustom"
      readonly buildCall: (treeVar: string) => string
      readonly sig: string | undefined
    }

type PendingDynamic = Exclude<PendingStmt, { kind: "raw" }>

function emitPendingSetter(entry: PendingDynamic, treeVar: string, ctx: CompileContext): string {
  if (entry.kind === "bindCustom") return entry.buildCall(treeVar)
  if (entry.kind === "bindSlot") {
    return `${useHelper(ctx, "setSlot")}(${entry.target}, ${entry.slot}, ${entry.code}, ${treeVar});`
  }
  const setter = useHelper(ctx, entry.kind === "bindProp" ? "setHostProp" : "setHostStyle")
  return `${setter}(${entry.target}, ${JSON.stringify(entry.key)}, ${entry.code}, ${treeVar});`
}

function emitStandaloneDynamic(item: PendingDynamic, ctx: CompileContext): string {
  if (item.kind === "bindCustom") {
    const treeVar = freshTreeVar(ctx)
    return `${useHelper(ctx, "bindEffect")}(${treeVar} => { ${item.buildCall(treeVar)} });`
  }
  if (item.kind === "bindSlot") {
    return `${useHelper(ctx, "bindSlot")}(${item.target}, ${item.slot}, () => (${item.code}));`
  }
  return `${useHelper(ctx, item.kind)}(${item.target}, ${JSON.stringify(item.key)}, () => (${item.code}));`
}

/**
 * Flush pending host/template statements, coalescing dynamic bindings that share the exact same
 * single-source reactive signature into a single `_$bindEffect(_t => { ... })` (Invariant I-C3).
 */
function materializeStatements(items: readonly PendingStmt[], ctx: CompileContext, allowCoalesce = true): string[] {
  if (!allowCoalesce) {
    return items.map(item => item.kind === "raw" ? item.code : emitStandaloneDynamic(item, ctx))
  }
  const groups = new Map<string, PendingDynamic[]>()
  for (const item of items) {
    if (item.kind !== "raw" && item.sig !== undefined) {
      let list = groups.get(item.sig)
      if (!list) groups.set(item.sig, list = [])
      list.push(item)
    }
  }
  const emitted = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (item.kind === "raw") {
      out.push(item.code)
      continue
    }
    const group = item.sig !== undefined ? groups.get(item.sig) : undefined
    if (group && group.length >= 2) {
      if (emitted.has(item.sig!)) continue
      emitted.add(item.sig!)
      const treeVar = freshTreeVar(ctx)
      const body = group.map(entry => emitPendingSetter(entry, treeVar, ctx)).join(" ")
      out.push(`${useHelper(ctx, "bindEffect")}(${treeVar} => { ${body} });`)
    } else {
      out.push(emitStandaloneDynamic(item, ctx))
    }
  }
  return out
}

const paddingEdgeKeySet = new Set(["top", "right", "bottom", "left"])
const borderEdgeKeySet = new Set(["width", "color"])
const stateStyleKeySet = new Set(["fill", "opacity", "color"])
const cornerRadiusKeySet = new Set(["topLeft", "topRight", "bottomRight", "bottomLeft"])

function extractPlainObjectFields(
  expr: t.Node,
  allowedKeys: ReadonlySet<string>,
): Map<string, t.Node> | undefined {
  if (expr.type !== "ObjectExpression" || expr.properties.length === 0) return undefined
  const fields = new Map<string, t.Node>()
  for (const prop of expr.properties) {
    if (prop.type !== "ObjectProperty" || prop.computed) return undefined
    const key = prop.key.type === "Identifier" ? prop.key.name
      : prop.key.type === "StringLiteral" ? prop.key.value
      : prop.key.type === "NumericLiteral" ? String(prop.key.value)
      : undefined
    if (!key || !allowedKeys.has(key)) return undefined
    const val = prop.value
    if (val.type === "ObjectPattern" || val.type === "ArrayPattern" || val.type === "RestElement" || val.type === "AssignmentPattern" || val.type === "VoidPattern") {
      return undefined
    }
    fields.delete(key)
    fields.set(key, val)
  }
  return fields
}

function tryBuildNestedPropSetter(
  hostKind: HostKind,
  name: string,
  expr: t.Node,
  target: string,
  scopeNode: t.Node,
  ctx: CompileContext,
): { buildCall: (treeVar?: string) => string; keyed: boolean } | undefined {
  if (name !== "padding" || !isContainerHostKind(hostKind)) return undefined
  const fields = extractPlainObjectFields(expr, paddingEdgeKeySet)
  if (!fields) return undefined
  let keyed = false
  const arg = (k: string): string => {
    const node = fields.get(k)
    if (!node) return "void 0"
    const meta = emitBindingWithMeta(node, ctx, false, scopeNode)
    if (meta.keyed) keyed = true
    return meta.code
  }
  const top = arg("top"), right = arg("right"), bottom = arg("bottom"), left = arg("left")
  return {
    keyed,
    buildCall: treeVar => {
      const fn = useHelper(ctx, "setPaddingEdges")
      return treeVar
        ? `${fn}(${target}, ${top}, ${right}, ${bottom}, ${left}, ${treeVar});`
        : `${fn}(${target}, ${top}, ${right}, ${bottom}, ${left});`
    },
  }
}

function tryBuildNestedStyleSetter(
  hostKind: HostKind,
  keyName: string,
  expr: t.Node,
  target: string,
  scopeNode: t.Node,
  ctx: CompileContext,
): { buildCall: (treeVar?: string) => string; keyed: boolean } | undefined {
  if (isTextHost(hostKind)) return undefined
  const borderId = BORDER_EDGE_IDS[keyName]
  if (borderId !== undefined) {
    const fields = extractPlainObjectFields(expr, borderEdgeKeySet)
    if (!fields) return undefined
    let keyed = false
    const arg = (k: string): string => {
      const node = fields.get(k)
      if (!node) return "void 0"
      const meta = emitBindingWithMeta(node, ctx, false, scopeNode)
      if (meta.keyed) keyed = true
      return meta.code
    }
    const width = arg("width"), color = arg("color")
    return {
      keyed,
      buildCall: treeVar => {
        const fn = useHelper(ctx, "setBorderEdge")
        return treeVar
          ? `${fn}(${target}, ${borderId}, ${width}, ${color}, ${treeVar});`
          : `${fn}(${target}, ${borderId}, ${width}, ${color});`
      },
    }
  }
  const stateId = STATE_STYLE_IDS[keyName]
  if (stateId !== undefined) {
    const fields = extractPlainObjectFields(expr, stateStyleKeySet)
    if (!fields) return undefined
    let keyed = false
    const arg = (k: string): string => {
      const node = fields.get(k)
      if (!node) return "void 0"
      const meta = emitBindingWithMeta(node, ctx, false, scopeNode)
      if (meta.keyed) keyed = true
      return meta.code
    }
    const fill = arg("fill"), opacity = arg("opacity"), color = arg("color")
    return {
      keyed,
      buildCall: treeVar => {
        const fn = useHelper(ctx, "setStateStyle")
        return treeVar
          ? `${fn}(${target}, ${stateId}, ${fill}, ${opacity}, ${color}, ${treeVar});`
          : `${fn}(${target}, ${stateId}, ${fill}, ${opacity}, ${color});`
      },
    }
  }
  if (keyName === "radius") {
    const fields = extractPlainObjectFields(expr, cornerRadiusKeySet)
    if (!fields) return undefined
    let keyed = false
    const arg = (k: string): string => {
      const node = fields.get(k)
      if (!node) return "void 0"
      const meta = emitBindingWithMeta(node, ctx, false, scopeNode)
      if (meta.keyed) keyed = true
      return meta.code
    }
    const tl = arg("topLeft"), tr = arg("topRight"), br = arg("bottomRight"), bl = arg("bottomLeft")
    return {
      keyed,
      buildCall: treeVar => {
        const fn = useHelper(ctx, "setCornerRadius")
        return treeVar
          ? `${fn}(${target}, ${tl}, ${tr}, ${br}, ${bl}, ${treeVar});`
          : `${fn}(${target}, ${tl}, ${tr}, ${br}, ${bl});`
      },
    }
  }
  return undefined
}

function pushDynamicStyleBinding(
  pending: PendingStmt[],
  hostKind: HostKind,
  target: string,
  keyName: string,
  valueExpr: t.Node,
  attrScope: ReturnType<StaticScopeAnalyzer["scopeOf"]>,
  scopeNode: t.Node,
  ctx: CompileContext,
): void {
  const nested = tryBuildNestedStyleSetter(hostKind, keyName, valueExpr, target, scopeNode, ctx)
  if (nested) {
    pending.push({
      kind: "bindCustom",
      buildCall: nested.buildCall,
      sig: nested.keyed ? undefined : ctx.analysis.reactiveSourceSignature(valueExpr, attrScope),
    })
    return
  }
  const meta = emitBindingWithMeta(valueExpr, ctx, false, scopeNode)
  const slot = slotOfStyleField(hostKind, keyName)
  const sig = meta.keyed ? undefined : ctx.analysis.reactiveSourceSignature(valueExpr, attrScope)
  if (slot !== undefined) {
    pending.push({ kind: "bindSlot", target, slot, code: meta.code, sig })
  } else {
    pending.push({ kind: "bindStyle", target, key: keyName, code: meta.code, sig })
  }
}

function pushDynamicPropBinding(
  pending: PendingStmt[],
  hostKind: HostKind,
  target: string,
  name: string,
  expr: t.Node,
  attrScope: ReturnType<StaticScopeAnalyzer["scopeOf"]>,
  scopeNode: t.Node,
  ctx: CompileContext,
  disableSig = false,
): void {
  const nested = tryBuildNestedPropSetter(hostKind, name, expr, target, scopeNode, ctx)
  if (nested) {
    pending.push({
      kind: "bindCustom",
      buildCall: nested.buildCall,
      sig: disableSig || nested.keyed ? undefined : ctx.analysis.reactiveSourceSignature(expr, attrScope),
    })
    return
  }
  const meta = emitBindingWithMeta(expr, ctx, false, scopeNode)
  const slot = slotOfHostProp(hostKind, name)
  const sig = disableSig || meta.keyed ? undefined : ctx.analysis.reactiveSourceSignature(expr, attrScope)
  if (slot !== undefined) {
    pending.push({ kind: "bindSlot", target, slot, code: meta.code, sig })
  } else {
    pending.push({ kind: "bindProp", target, key: name, code: meta.code, sig })
  }
}

function emitStaticHostPropStmt(
  hostKind: HostKind,
  target: string,
  name: string,
  expr: t.Node | undefined,
  code: string,
  scopeNode: t.Node | undefined,
  ctx: CompileContext,
): string {
  if (expr && scopeNode) {
    const nested = tryBuildNestedPropSetter(hostKind, name, expr, target, scopeNode, ctx)
    if (nested) return nested.buildCall()
  }
  const slot = slotOfHostProp(hostKind, name)
  if (slot !== undefined) return `${useHelper(ctx, "setSlot")}(${target}, ${slot}, ${code});`
  return `${useHelper(ctx, "setHostProp")}(${target}, ${JSON.stringify(name)}, ${code});`
}

function emitStaticHostStyleStmt(
  hostKind: HostKind,
  target: string,
  keyName: string,
  expr: t.Node,
  code: string,
  scopeNode: t.Node,
  ctx: CompileContext,
): string {
  const nested = tryBuildNestedStyleSetter(hostKind, keyName, expr, target, scopeNode, ctx)
  if (nested) return nested.buildCall()
  const slot = slotOfStyleField(hostKind, keyName)
  if (slot !== undefined) return `${useHelper(ctx, "setSlot")}(${target}, ${slot}, ${code});`
  return `${useHelper(ctx, "setHostStyle")}(${target}, ${JSON.stringify(keyName)}, ${code});`
}

function emitBindingWithMeta(expr: t.Node, ctx: CompileContext, spread = false, scopeNode?: t.Node): { code: string; keyed: boolean } {
  const rewritten = ctx.keyed?.rewrite(expr, () => useHelper(ctx, "selectKey"), spread, scopeNode)
  if (rewritten !== undefined) return { code: rewritten, keyed: true }
  return { code: emitExpression(expr, ctx), keyed: false }
}

function hoistStaticValue(expr: t.Node, code: string, scope: ReturnType<StaticScopeAnalyzer["scopeOf"]>, ctx: CompileContext): string {
  if (!ctx.hoistTemplates) return code
  const tier = ctx.analysis.hoistTier(expr, scope)
  if (tier === "none") return code
  const name = freshConstVar(ctx)
  if (tier === "eager") {
    ctx.hoistedConsts.push(`const ${name} = ${code};`)
    return name
  }
  ctx.hoistedConsts.push(`let ${name};`)
  return `(${name} ??= ${code})`
}

const hoistablePropObjects = new Set(["padding", "transition", "transform", "accessibility"])
const hoistableStyleObjects = new Set([
  "border", "borderTop", "borderRight", "borderBottom", "borderLeft",
  "hover", "pressed", "active", "focused", "focus", "focusVisible", "disabled",
  "shadow", "ring", "radius", "transform", "origin", "paintEffect", "backdropEffect",
])

function resolveTemplateExpr(
  expr: t.Node,
  scope: ReturnType<StaticScopeAnalyzer["scopeOf"]>,
  ctx: CompileContext,
  emit: () => string,
): { tier: TemplateHoistTier; code: string } {
  const inlined = ctx.analysis.inlineConstantCode(expr, scope)
  if (inlined !== undefined) return { tier: "eager", code: inlined }
  const tier = ctx.analysis.hoistTier(expr, scope)
  return { tier, code: emit() }
}

function textItemsHoistTier(
  items: readonly (ChildExpression | t.JSXText)[],
  ctx: CompileContext,
): TemplateHoistTier {
  let tier: TemplateHoistTier = "eager"
  for (const child of items) {
    if (child.type === "JSXText") continue
    if (child.type === "JSXExpressionContainer") {
      const scope = ctx.analysis.scopeOf(child)
      if (ctx.analysis.inlineConstantCode(child.expression, scope) !== undefined) continue
      const next = ctx.analysis.hoistTier(child.expression, scope)
      if (next === "none") return "none"
      if (next === "lazy") tier = "lazy"
      continue
    }
    return "none"
  }
  return tier
}

const templateAlwaysDisallowedAttrs = new Set(["classList", "vars"])

function isTemplateEligibleHost(node: t.JSXElement, ctx: CompileContext): boolean {
  if (!ctx.resolvedHosts.has(node)) return false
  const elemScope = ctx.analysis.scopeOf(node)
  let classAttrCount = 0
  for (const attr of node.openingElement.attributes) {
    if (attr.type === "JSXSpreadAttribute") return false
    if (attr.name.type !== "JSXIdentifier") continue
    const name = attr.name.name
    if (templateAlwaysDisallowedAttrs.has(name)) return false
    if (name === "class" || name === "className") {
      classAttrCount++
      if (classAttrCount > 1) return false
      if (attr.value == null || attr.value.type === "StringLiteral") continue
      if (attr.value.type !== "JSXExpressionContainer" || attr.value.expression.type === "JSXEmptyExpression") return false
      const attrScope = ctx.analysis.scopeOf(attr.value) ?? elemScope
      if (isDynamicExpression(attr.value.expression, ctx, attrScope)) return false
      if (ctx.analysis.hoistTier(attr.value.expression, attrScope) === "none") return false
    }
  }
  return true
}

function hasTemplateEligibleChild(node: t.JSXElement, hostKind: HostKind, ctx: CompileContext): boolean {
  if (isTextHost(hostKind)) return false
  const children = significantChildren(node.children)
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (child.type === "JSXElement" && isTemplateEligibleHost(child, ctx)) return true
  }
  return false
}

/**
 * Determine whether an expression may read reactive signals or getter props.
 * Delegates to `StaticScopeAnalyzer` so immutable `const`s, `<For>`/`<LazyList>` items,
 * and proven pure helpers stay non-dynamic while all unknown calls/members remain dynamic.
 */
function isDynamicExpression(
  node: t.Node,
  ctx: CompileContext,
  scope?: ReturnType<StaticScopeAnalyzer["scopeOf"]>,
  lazyJsx = false,
): boolean {
  return ctx.analysis.isDynamic(node, scope, lazyJsx)
}

function propKeyText(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name)
}

function jsxNameToCode(name: t.JSXIdentifier | t.JSXMemberExpression | t.JSXNamespacedName): string {
  if (name.type === "JSXIdentifier") return name.name
  if (name.type === "JSXMemberExpression") return `${jsxNameToCode(name.object)}.${name.property.name}`
  return `${name.namespace.name}:${name.name.name}`
}

/**
 * Slice an expression, replacing nested JSX and proven field selectors with their compiled output.
 */
type JsxEmitter = (node: t.JSXElement | t.JSXFragment, ctx: CompileContext) => string

function emitExpression(node: t.Node, ctx: CompileContext, emitJsx: JsxEmitter = emitView): string {
  const field = ctx.storeFields.get(node)
  if (field !== undefined) { ctx.transformed++; return field }
  if (node.type === "SequenceExpression") return `(${node.expressions.map(expr => emitExpression(expr, ctx, emitJsx)).join(", ")})`
  if (node.type === "JSXElement" || node.type === "JSXFragment") return emitJsx(node, ctx)

  const start = node.start!
  const end = node.end!
  if (!ctx.containsEdits.has(node)) return ctx.source.slice(start, end)
  const nested: t.Node[] = []

  function findEdits(current: t.Node): void {
    if (current !== node && (current.type === "JSXElement" || current.type === "JSXFragment" || ctx.storeFields.has(current))) {
      nested.push(current)
      return
    }
    if (ctx.containsEdits.has(current)) visitChildren(current, findEdits)
  }

  findEdits(node)

  nested.sort((a, b) => a.start! - b.start!)
  let out = ""
  let cursor = start
  for (const edit of nested) {
    out += ctx.source.slice(cursor, edit.start!)
    out += emitExpression(edit, ctx, emitJsx)
    cursor = edit.end!
  }
  out += ctx.source.slice(cursor, end)
  return out
}

function emitBinding(expr: t.Node, ctx: CompileContext, spread = false, scopeNode?: t.Node): string {
  return ctx.keyed?.rewrite(expr, () => useHelper(ctx, "selectKey"), spread, scopeNode) ?? emitExpression(expr, ctx)
}

type ChildExpression = t.JSXExpressionContainer | t.JSXElement | t.JSXFragment

interface TextBinding { code: string; dynamic: boolean; sig?: string }

function containsJsx(node: t.Node, ctx: CompileContext): boolean {
  if (!ctx.containsEdits.has(node)) return false
  if (node.type === "JSXElement" || node.type === "JSXFragment") return true
  let found = false
  visitChildren(node, child => { found ||= containsJsx(child, ctx) })
  return found
}

function textBody(
  children: readonly (ChildExpression | t.JSXText)[],
  ctx: CompileContext,
  asString = false,
  inlineConstants = false,
): TextBinding | undefined {
  if (!children.length) return
  const parts: string[] = []
  let dynamic = false
  let sig: string | undefined
  let sigAborted = false
  const mergeSig = (next: string | undefined) => {
    if (sigAborted) return
    if (next === undefined) { sigAborted = true; sig = undefined; return }
    if (sig === undefined) sig = next
    else if (sig !== next) { sigAborted = true; sig = undefined }
  }
  for (const child of children) {
    if (child.type === "JSXText") parts.push(JSON.stringify(child.value))
    else if (child.type === "JSXExpressionContainer") {
      const expr = child.expression
      const scope = ctx.analysis.scopeOf(child)
      if (containsJsx(expr, ctx)) throw new Error("Text accepts plain text children. Put inline Text inside Paragraph.")
      const inlined = inlineConstants ? ctx.analysis.inlineConstantCode(expr, scope) : undefined
      let code: string
      let isKeyed = false
      if (inlined !== undefined) {
        code = inlined
      } else if (!asString && children.length === 1) {
        const meta = emitBindingWithMeta(expr, ctx, false, child)
        code = meta.code
        isKeyed = meta.keyed
      } else {
        code = emitExpression(expr, ctx)
      }
      const exprDyn = isDynamicExpression(expr, ctx, scope)
      if (exprDyn) {
        dynamic = true
        mergeSig(isKeyed ? undefined : ctx.analysis.reactiveSourceSignature(expr, scope))
      }
      // Each piece of a mixed body contributes a string. Concatenate directly without allocating a child array.
      if ((!asString && children.length === 1) || expr.type === "TemplateLiteral" || expr.type === "StringLiteral") parts.push(code)
      else if (expr.type === "NumericLiteral") parts.push(JSON.stringify(String(expr.value)))
      else if (expr.type === "NullLiteral" || expr.type === "BooleanLiteral") parts.push('""')
      else parts.push(`${useHelper(ctx, "textFromChildren")}((${code}))`)
    } else throw new Error("Text accepts plain text children. Put inline Text inside Paragraph.")
  }
  return { code: parts.join(" + "), dynamic, sig: dynamic && !sigAborted ? sig : undefined }
}

function textChildren(node: t.JSXElement | t.JSXFragment): (ChildExpression | t.JSXText)[] {
  if (node.children.some(child => child.type === "JSXSpreadChild")) throw new Error("Use an expression for text children.")
  return significantChildren(node.children, true)
}

/** A Paragraph owns one sequence of TextRuns. Inline JSX describes its values without constructing child hosts. */
function paragraphBody(children: readonly (ChildExpression | t.JSXText)[], ctx: CompileContext): TextBinding {
  let dynamic = false
  const expression = (expr: t.Node, scope: ReturnType<StaticScopeAnalyzer["scopeOf"]>): string => {
    dynamic ||= isDynamicExpression(expr, ctx, scope)
    return emitExpression(expr, ctx, inline)
  }
  const inline: JsxEmitter = node => {
    ctx.transformed++
    if (node.type === "JSXFragment") return parts(textChildren(node))
    if (ctx.resolvedHosts.get(node) !== "text") throw new Error("Paragraph accepts plain text and inline Text. Use runs for programmatic spans.")
    const body = textBody(textChildren(node), ctx, true)
    const attrs = node.openingElement.attributes
    let source: t.JSXAttribute | undefined
    for (const attr of attrs) {
      if (attr.type === "JSXSpreadAttribute") continue
      const name = jsxNameToCode(attr.name)
      if (name === "text" || name === "children") {
        if (source || body) throw new Error("Choose one text source: children or text.")
        source = attr
      } else if (name !== "key" && !inlineTextFields.has(name)) {
        throw new Error(`Inline Text does not support "${name}". Put paragraph-wide properties on Paragraph.`)
      }
      if (attr.value && containsJsx(attr.value, ctx)) throw new Error("Inline Text accepts plain text and run properties.")
    }
    const spread = attrs.some(attr => attr.type === "JSXSpreadAttribute")
    // A spread may contain getters. Snapshot it once in the paragraph binding, with JSX content taking precedence.
    if (spread) {
      dynamic = true
      const collected = collectPropSegments(node, ctx, new Set(body ? ["key", "text", "children"] : ["key"]))
      collected.flush()
      const props = mergedProps(collected.segments, collected.hasDynamicSpread, ctx)
      return `${useHelper(ctx, "inlineTextRun")}(${props}${body ? `, ${body.code}` : ""})`
    }
    const value = source?.value
    const content = value?.type === "JSXExpressionContainer" ? textBody([value], ctx, true) : body
    dynamic ||= !!content?.dynamic
    const text = value?.type === "StringLiteral" ? JSON.stringify(value.value) : content?.code ?? '""'
    const { currentEntries } = collectPropSegments(node, ctx, new Set(["key", "text", "children"]), () => { dynamic = true })
    return `({ ${[`text: ${text}`, ...currentEntries.values()].join(", ")} })`
  }
  function parts(items: readonly (ChildExpression | t.JSXText)[]): string {
    const fields: string[] = []
    let plain: (ChildExpression | t.JSXText)[] = []
    let flatten = false
    function flush(): void {
      const body = textBody(plain, ctx, true)
      if (body) { fields.push(`{ text: ${body.code} }`); dynamic ||= body.dynamic }
      plain = []
    }
    for (const child of items) {
      if (child.type === "JSXText" || (child.type === "JSXExpressionContainer" && !containsJsx(child.expression, ctx))) {
        plain.push(child)
      } else {
        flush()
        flatten ||= child.type !== "JSXElement"
        fields.push(child.type === "JSXExpressionContainer" ? expression(child.expression, ctx.analysis.scopeOf(child)) : inline(child, ctx))
      }
    }
    flush()
    return flatten ? `${useHelper(ctx, "paragraphRuns")}(${fields.join(", ")})` : `[${fields.join(", ")}]`
  }
  const code = parts(children)
  return { code, dynamic }
}

function emitView(node: t.JSXElement | t.JSXFragment, ctx: CompileContext): string {
  return node.type === "JSXElement" ? emitJsxElement(node, ctx) : emitJsxFragment(node, ctx)
}

function emitJsxFragment(node: t.JSXFragment, ctx: CompileContext): string {
  ctx.transformed++
  const items = significantChildren(node.children)
  if (items.length === 0) return "null"
  const parts = items.map(child => {
    if (child.type === "JSXElement") return emitJsxElement(child, ctx)
    if (child.type === "JSXFragment") return emitJsxFragment(child, ctx)
    const code = emitExpression(child.expression, ctx)
    return isDynamicExpression(child.expression, ctx, ctx.analysis.scopeOf(child)) ? `() => (${code})` : code
  })
  return parts.length === 1 ? parts[0] : `[${parts.join(", ")}]`
}

/**
 * Props of an element in attribute order, as `mergeProps` segments: literal props (dynamic values behind getters) and
 * spread arguments. Later attributes win over earlier ones, exactly like JSX.
 */
function collectPropSegments(
  node: t.JSXElement,
  ctx: CompileContext,
  skip: ReadonlySet<string>,
  // A run is already inside its parent's binding, so it reads field values immediately.
  mode?: "host" | (() => void),
  /** A guard prop whose `signal() === key` needs only the subscription of that key. */
  keyedPropName?: string,
): { segments: string[]; currentEntries: Map<string, string>; hasDynamicSpread: boolean; setProp(name: string, entry: string): void; flush(): void } {
  const segments: string[] = []
  const isolated = mode === "host" && ctx.keyed?.isolatedSpread(node, skip)
  const currentEntries = new Map<string, string>()
  const setProp = (name: string, entry: string) => {
    currentEntries.delete(name)
    currentEntries.set(name, entry)
  }
  const state = {
    segments,
    currentEntries,
    hasDynamicSpread: false,
    setProp,
    flush(): void {
      if (currentEntries.size === 0) return
      segments.push(`{ ${[...currentEntries.values()].join(", ")} }`)
      currentEntries.clear()
    },
  }
  const elemScope = ctx.analysis.scopeOf(node)
  for (const attr of node.openingElement.attributes) {
    if (attr.type === "JSXSpreadAttribute") {
      state.flush()
      const expr = attr.argument
      const code = isolated === attr ? emitBinding(expr, ctx, true) : emitExpression(expr, ctx)
      if (isDynamicExpression(expr, ctx, elemScope)) {
        state.hasDynamicSpread = true
        segments.push(`() => (${code})`)
      } else {
        segments.push(code)
      }
      continue
    }
    if (attr.name.type !== "JSXIdentifier") continue
    const name = attr.name.name
    if (skip.has(name)) continue

    if (attr.value == null) {
      setProp(name, `${propKeyText(name)}: true`)
      continue
    }
    if (attr.value.type === "StringLiteral") {
      setProp(name, `${propKeyText(name)}: ${JSON.stringify(attr.value.value)}`)
      continue
    }
    if (attr.value.type !== "JSXExpressionContainer" || attr.value.expression.type === "JSXEmptyExpression") continue
    const expr = attr.value.expression
    const attrScope = ctx.analysis.scopeOf(attr.value) ?? elemScope
    const code = emitExpression(expr, ctx)

    // A component controls when it constructs JSX-valued props such as fallback.
    if (isDynamicExpression(expr, ctx, attrScope, true)) {
      if (typeof mode !== "function") {
        const value = name === keyedPropName ? emitBinding(expr, ctx, false, attr.value) : code
        setProp(name, `get ${propKeyText(name)}() { return ${value} }`)
        continue
      }
      mode()
    }
    setProp(name, `${propKeyText(name)}: ${code}`)
  }
  return state
}

function mergedProps(segments: readonly string[], hasDynamicSpread: boolean, ctx: CompileContext): string {
  if (segments.length === 0) return "{}"
  return segments.length === 1 && !hasDynamicSpread
    ? segments[0]
    : `${useHelper(ctx, "mergeProps")}(${segments.join(", ")})`
}

function isStaticScalarStyleExpr(
  field: string,
  expr: t.Node,
  scope: ReturnType<StaticScopeAnalyzer["scopeOf"]>,
  ctx: CompileContext,
): boolean {
  if (field === "fill") return ctx.analysis.isStaticSolidColor(expr, scope)
  if (field === "radius") return ctx.analysis.isStaticNumeric(expr, scope)
  return false
}

function emitStaticSubtreeTemplate(rootNode: t.JSXElement, rootKind: HostKind, ctx: CompileContext): string {
  const tplVar = freshTemplateVar(ctx)
  const templateNodes: string[] = []
  const staticCaps: number[] = []
  const exposedPos = new Map<number, number>([[0, 0]])
  const exposedList: number[] = [0]
  const pending: PendingStmt[] = []
  let templateLazy = false
  let elVar: string | undefined
  const getEl = () => (elVar ??= freshEl(ctx))
  const expose = (nodeIdx: number): string => {
    let pos = exposedPos.get(nodeIdx)
    if (pos === undefined) {
      pos = exposedList.length
      exposedList.push(nodeIdx)
      exposedPos.set(nodeIdx, pos)
    }
    return `${getEl()}[${pos}]`
  }

  function visitNode(node: t.JSXElement, hostKind: HostKind, parentIdx: number): void {
    ctx.transformed++
    const myIdx = templateNodes.length
    templateNodes.push("")
    let nodeCap = capOfHostKind(hostKind)
    staticCaps.push(nodeCap)
    const elemScope = ctx.analysis.scopeOf(node)

    const hoistedProps: string[] = []
    let explicitChildrenAttr: t.JSXAttribute | undefined
    for (const attr of node.openingElement.attributes) {
      if (attr.type === "JSXAttribute" && attr.name.type === "JSXIdentifier" && attr.name.name === "children") {
        explicitChildrenAttr = attr
      }
    }

    const textual = isTextHost(hostKind)
    let items = textual ? textChildren(node) : []
    const explicit = explicitChildrenAttr?.value
    if (textual && !items.length && explicit && explicit.type !== "StringLiteral" && containsJsx(explicit, ctx)) {
      items = [explicit]
    }
    const rich = hostKind === "paragraph" && items.some(item => containsJsx(item, ctx))
    const textTier = !rich && items.length ? textItemsHoistTier(items, ctx) : "none"
    const body = rich ? paragraphBody(items, ctx) : items.length ? textBody(items, ctx, false, textTier !== "none") : undefined
    const bodyKey = rich ? "runs" : "text"
    if (hostKind === "text" && node.openingElement.attributes.some(attr => attr.type === "JSXAttribute" && attr.name.name === "href")) {
      throw new Error("Use href on inline Text inside Paragraph.")
    }
    if (textual && (body || explicitChildrenAttr) && node.openingElement.attributes.some(attr =>
      attr.type === "JSXAttribute" && attr.name.type === "JSXIdentifier" && (attr.name.name === "text" || attr.name.name === "runs"))) {
      throw new Error("Choose one text source: children, text, or runs.")
    }

    const lastAttr = new Map<string, t.JSXAttribute>()
    for (const attr of node.openingElement.attributes) {
      if (attr.type === "JSXSpreadAttribute" || attr.name.type !== "JSXIdentifier") continue
      const name = textual && !body && attr.name.name === "children" ? "text" : attr.name.name
      if (name === "key" || name === "children") continue
      lastAttr.set(name, attr)
    }

    for (const attr of node.openingElement.attributes) {
      if (attr.type === "JSXSpreadAttribute" || attr.name.type !== "JSXIdentifier") continue
      const name = textual && !body && attr.name.name === "children" ? "text" : attr.name.name
      if (name === "key" || name === "children") continue
      if (lastAttr.get(name) !== attr) continue

      if (attr.value == null) {
        nodeCap |= capOfHostPropKey(hostKind, name)
        hoistedProps.push(`${propKeyText(name)}: true`)
        continue
      }
      if (attr.value.type === "StringLiteral") {
        nodeCap |= capOfHostPropKey(hostKind, name)
        hoistedProps.push(`${propKeyText(name)}: ${JSON.stringify(attr.value.value)}`)
        continue
      }
      if (attr.value.type !== "JSXExpressionContainer" || attr.value.expression.type === "JSXEmptyExpression") continue
      const attrContainer = attr.value
      const expr = attrContainer.expression
      const attrScope = ctx.analysis.scopeOf(attrContainer) ?? elemScope

      if (name === "style" && expr.type === "ObjectExpression" && expr.properties.every(p =>
        p.type === "ObjectProperty" && !p.computed &&
        (p.key.type === "Identifier" || p.key.type === "StringLiteral" || p.key.type === "NumericLiteral") &&
        p.value.type !== "ObjectPattern" && p.value.type !== "ArrayPattern" &&
        p.value.type !== "RestElement" && p.value.type !== "AssignmentPattern")) {
        const styleKeyOf = (key: t.ObjectProperty["key"]) =>
          key.type === "Identifier" ? key.name : key.type === "StringLiteral" ? key.value : String((key as t.NumericLiteral).value)
        const lastStyleProp = new Map<string, t.ObjectProperty>()
        for (const prop of expr.properties) {
          if (prop.type === "ObjectProperty") lastStyleProp.set(styleKeyOf(prop.key), prop)
        }
        const hoistedStyleFields: string[] = []
        for (const prop of expr.properties) {
          if (prop.type !== "ObjectProperty") continue
          const keyName = styleKeyOf(prop.key)
          if (lastStyleProp.get(keyName) !== prop) continue
          if (isDynamicExpression(prop.value, ctx, attrScope)) {
            pushDynamicStyleBinding(pending, hostKind, expose(myIdx), keyName, prop.value, attrScope, attrContainer, ctx)
          } else {
            const resolved = resolveTemplateExpr(prop.value, attrScope, ctx, () => emitBinding(prop.value, ctx, false, attrContainer))
            if (resolved.tier !== "none") {
              if (resolved.tier === "lazy") templateLazy = true
              nodeCap |= capOfStyleKey(keyName, isStaticScalarStyleExpr(keyName, prop.value, attrScope, ctx))
              hoistedStyleFields.push(`${propKeyText(keyName)}: ${resolved.code}`)
            } else {
              const finalCode = prop.value.type === "ObjectExpression" && hoistableStyleObjects.has(keyName)
                ? hoistStaticValue(prop.value, resolved.code, attrScope, ctx)
                : resolved.code
              pending.push({ kind: "raw", code: emitStaticHostStyleStmt(hostKind, expose(myIdx), keyName, prop.value, finalCode, attrContainer, ctx) })
            }
          }
        }
        if (hoistedStyleFields.length > 0) {
          hoistedProps.push(`style: { ${hoistedStyleFields.join(", ")} }`)
        }
        continue
      }

      if (isDynamicExpression(expr, ctx, attrScope)) {
        pushDynamicPropBinding(pending, hostKind, expose(myIdx), name, expr, attrScope, attrContainer, ctx)
      } else {
        const resolved = resolveTemplateExpr(expr, attrScope, ctx, () => emitBinding(expr, ctx, false, attrContainer))
        if (resolved.tier !== "none") {
          if (resolved.tier === "lazy") templateLazy = true
          nodeCap |= name === "style" ? CAP_COLD_PAINT : capOfHostPropKey(hostKind, name)
          hoistedProps.push(`${propKeyText(name)}: ${resolved.code}`)
        } else {
          const finalCode = expr.type === "ObjectExpression" && hoistablePropObjects.has(name)
            ? hoistStaticValue(expr, resolved.code, attrScope, ctx)
            : resolved.code
          pending.push({ kind: "raw", code: emitStaticHostPropStmt(hostKind, expose(myIdx), name, expr, finalCode, attrContainer, ctx) })
        }
      }
    }

    if (body) {
      if (body.dynamic) {
        const slot = slotOfHostProp(hostKind, bodyKey)
        if (slot !== undefined) {
          pending.push({ kind: "bindSlot", target: expose(myIdx), slot, code: body.code, sig: rich ? undefined : body.sig })
        } else {
          pending.push({ kind: "bindProp", target: expose(myIdx), key: bodyKey, code: body.code, sig: rich ? undefined : body.sig })
        }
      } else if (!rich && textTier !== "none") {
        if (textTier === "lazy") templateLazy = true
        hoistedProps.push(`${bodyKey}: ${body.code}`)
      } else {
        pending.push({ kind: "raw", code: emitStaticHostPropStmt(hostKind, expose(myIdx), bodyKey, undefined, body.code, undefined, ctx) })
      }
    }

    staticCaps[myIdx] = nodeCap
    templateNodes[myIdx] = hoistedProps.length > 0
      ? `{ kind: ${JSON.stringify(hostKind)}, parentIndex: ${parentIdx}, props: { ${hoistedProps.join(", ")} } }`
      : `{ kind: ${JSON.stringify(hostKind)}, parentIndex: ${parentIdx} }`

    if (!textual) {
      const children = significantChildren(node.children)
      if (children.length === 0 && explicitChildrenAttr?.value) {
        if (explicitChildrenAttr.value.type === "JSXExpressionContainer" && explicitChildrenAttr.value.expression.type !== "JSXEmptyExpression") {
          const expr = explicitChildrenAttr.value.expression
          const code = emitExpression(expr, ctx)
          if (isDynamicExpression(expr, ctx, ctx.analysis.scopeOf(explicitChildrenAttr.value) ?? elemScope)) {
            pending.push({ kind: "raw", code: `${useHelper(ctx, "insert")}(${expose(myIdx)}, () => (${code}));` })
          } else {
            pending.push({ kind: "raw", code: `${useHelper(ctx, "append")}(${expose(myIdx)}, ${code});` })
          }
        }
      } else if (children.length > 0) {
        // Hoist ALL template-eligible static host children (before, between, and after dynamic/component children)
        // into the same `_$template`, and insert interleaved non-template children before their next static anchor.
        const staticNodeIdx: (number | undefined)[] = new Array(children.length)
        for (let i = 0; i < children.length; i++) {
          const child = children[i]
          if (child.type === "JSXElement" && isTemplateEligibleHost(child, ctx)) {
            const childIdx = templateNodes.length
            visitNode(child, ctx.resolvedHosts.get(child)!, myIdx)
            staticNodeIdx[i] = childIdx
          }
        }
        // Compute the nearest subsequent static template child index for each position (undefined = trailing).
        const nextAnchorIdx: (number | undefined)[] = new Array(children.length)
        let currentAnchor: number | undefined
        for (let i = children.length - 1; i >= 0; i--) {
          if (staticNodeIdx[i] !== undefined) currentAnchor = staticNodeIdx[i]
          else nextAnchorIdx[i] = currentAnchor
        }

        let pendingStatic: string[] = []
        let pendingAnchor: number | undefined
        const flushStatic = (): void => {
          if (pendingStatic.length === 0) return
          if (pendingAnchor !== undefined) {
            pending.push({
              kind: "raw",
              code: `${useHelper(ctx, "appendBefore")}(${expose(myIdx)}, ${expose(pendingAnchor)}, ${pendingStatic.join(", ")});`,
            })
          } else {
            pending.push({ kind: "raw", code: `${useHelper(ctx, "append")}(${expose(myIdx)}, ${pendingStatic.join(", ")});` })
          }
          pendingStatic = []
          pendingAnchor = undefined
        }

        for (let i = 0; i < children.length; i++) {
          if (staticNodeIdx[i] !== undefined) {
            flushStatic()
            continue
          }
          const anchor = nextAnchorIdx[i]
          if (pendingStatic.length > 0 && pendingAnchor !== anchor) flushStatic()
          const child = children[i]
          if (child.type === "JSXElement") {
            pendingAnchor = anchor
            pendingStatic.push(emitJsxElement(child, ctx))
          } else if (child.type === "JSXFragment") {
            pendingAnchor = anchor
            pendingStatic.push(emitJsxFragment(child, ctx))
          } else {
            const expr = child.expression
            const code = emitExpression(expr, ctx)
            if (isDynamicExpression(expr, ctx, ctx.analysis.scopeOf(child) ?? elemScope)) {
              flushStatic()
              if (anchor !== undefined) {
                pending.push({
                  kind: "raw",
                  code: `${useHelper(ctx, "insert")}(${expose(myIdx)}, () => (${code}), ${expose(anchor)});`,
                })
              } else {
                pending.push({ kind: "raw", code: `${useHelper(ctx, "insert")}(${expose(myIdx)}, () => (${code}));` })
              }
            } else {
              pendingAnchor = anchor
              pendingStatic.push(code)
            }
          }
        }
        flushStatic()
      }
    }
  }

  visitNode(rootNode, rootKind, -1)
  const statements = materializeStatements(pending, ctx)
  const hasNonZeroCap = staticCaps.some(c => c !== 0)
  const tplCall = hasNonZeroCap
    ? `${useHelper(ctx, "template")}([${templateNodes.join(", ")}], [${exposedList.join(", ")}], [${staticCaps.join(", ")}])`
    : `${useHelper(ctx, "template")}([${templateNodes.join(", ")}], [${exposedList.join(", ")}])`
  let instantiateCall: string
  if (templateLazy) {
    ctx.hoistedTemplates.push(`let ${tplVar};`)
    instantiateCall = `${useHelper(ctx, "instantiate")}(${tplVar} ??= ${tplCall})`
  } else {
    ctx.hoistedTemplates.push(`const ${tplVar} = ${tplCall};`)
    instantiateCall = `${useHelper(ctx, "instantiate")}(${tplVar})`
  }
  if (statements.length === 0) return `${instantiateCall}[0]`
  const el = getEl()
  return `(() => { const ${el} = ${instantiateCall}; ${statements.join(" ")} return ${el}[0]; })()`
}

function emitHostElement(node: t.JSXElement, hostKind: HostKind, ctx: CompileContext): string {
  if (ctx.hoistTemplates && isTemplateEligibleHost(node, ctx) && hasTemplateEligibleChild(node, hostKind, ctx)) {
    return emitStaticSubtreeTemplate(node, hostKind, ctx)
  }
  ctx.transformed++
  const el = freshEl(ctx)
  const staticProps: string[] = []
  const pending: PendingStmt[] = []
  let hasDynamicClass = false
  let explicitChildrenAttr: t.JSXAttribute | undefined

  for (const attr of node.openingElement.attributes) {
    if (attr.type === "JSXAttribute" && attr.name.type === "JSXIdentifier" && attr.name.name === "children") {
      explicitChildrenAttr = attr
    }
  }

  const textual = isTextHost(hostKind)
  let items = textual ? textChildren(node) : []
  const explicit = explicitChildrenAttr?.value
  if (textual && !items.length && explicit && explicit.type !== "StringLiteral" && containsJsx(explicit, ctx)) {
    items = [explicit]
  }
  const rich = hostKind === "paragraph" && items.some(item => containsJsx(item, ctx))
  const body = rich ? paragraphBody(items, ctx) : items.length ? textBody(items, ctx) : undefined
  const bodyKey = rich ? "runs" : "text"
  if (hostKind === "text" && node.openingElement.attributes.some(attr => attr.type === "JSXAttribute" && attr.name.name === "href")) {
    throw new Error("Use href on inline Text inside Paragraph.")
  }
  if (textual && (body || explicitChildrenAttr) && node.openingElement.attributes.some(attr =>
    attr.type === "JSXAttribute" && attr.name.type === "JSXIdentifier" && (attr.name.name === "text" || attr.name.name === "runs"))) {
    throw new Error("Choose one text source: children, text, or runs.")
  }

  // Detect a single compiler-emitted non-spread Tailwind merge (`{..._mergeTwHostProps([...], isText)}`, 2 args).
  // That stays off the slow `createSpreadHost` + `mergeProps` + `Proxy` path.
  const elemScope = ctx.analysis.scopeOf(node)
  let spreadCount = 0
  let singleSpread: t.JSXSpreadAttribute | undefined
  for (const attr of node.openingElement.attributes) {
    if (attr.type === "JSXSpreadAttribute") {
      spreadCount++
      singleSpread = attr
    }
  }
  let twSpreadAttr: t.JSXSpreadAttribute | undefined
  if (spreadCount === 1 && singleSpread && ctx.twMergeLocals.size > 0) {
    const arg = unwrapExpression(singleSpread.argument)
    if (
      arg.type === "CallExpression" &&
      arg.arguments.length === 2 &&
      arg.callee.type === "Identifier" &&
      ctx.twMergeLocals.has(arg.callee.name) &&
      (!elemScope || !elemScope.isShadowed(arg.callee.name))
    ) {
      twSpreadAttr = singleSpread
    }
  }

  // A user spread makes attribute order matter (`<Rect {...a} width={1} />` keeps width 1), so every attribute joins one
  // merged props object that a single effect applies.
  const hasUserSpread = spreadCount > 0 && !twSpreadAttr
  let merged: string | undefined
  let twReadCode: string | undefined
  if (twSpreadAttr) {
    const isolated = ctx.keyed?.isolatedSpread(node, new Set(textual && !body ? ["key"] : ["key", "children"]))
    twReadCode = isolated === twSpreadAttr
      ? emitBinding(twSpreadAttr.argument, ctx, true)
      : emitExpression(twSpreadAttr.argument, ctx)
  } else if (hasUserSpread) {
    const collected = collectPropSegments(node, ctx, new Set(textual && !body ? ["key"] : ["key", "children"]), "host")
    collected.flush()
    merged = mergedProps(collected.segments, collected.hasDynamicSpread, ctx)
  }

  // Last-write-wins: resolve the final attribute per normalized name so an earlier dynamic prop
  // never registers a bindProp/bindStyle effect that overwrites a later attribute of the same name.
  const lastAttr = new Map<string, t.JSXAttribute>()
  if (!hasUserSpread) {
    for (const attr of node.openingElement.attributes) {
      if (attr.type === "JSXSpreadAttribute" || attr.name.type !== "JSXIdentifier") continue
      const name = textual && !body && attr.name.name === "children" ? "text" : attr.name.name
      if (name === "key" || name === "children") continue
      lastAttr.set(name, attr)
    }
  }

  for (const attr of hasUserSpread ? [] : node.openingElement.attributes) {
    if (attr.type === "JSXSpreadAttribute" || attr.name.type !== "JSXIdentifier") continue
    const name = textual && !body && attr.name.name === "children" ? "text" : attr.name.name
    if (name === "key" || name === "children") continue
    if (lastAttr.get(name) !== attr) continue

    if (attr.value == null) {
      staticProps.push(`${propKeyText(name)}: true`)
      continue
    }
    if (attr.value.type === "StringLiteral") {
      staticProps.push(`${propKeyText(name)}: ${JSON.stringify(attr.value.value)}`)
      continue
    }
    if (attr.value.type !== "JSXExpressionContainer" || attr.value.expression.type === "JSXEmptyExpression") continue
    const expr = attr.value.expression
    const attrScope = ctx.analysis.scopeOf(attr.value) ?? elemScope

    // Split `style={{ ... }}` object literals into static initial fields + per-field `bindStyle` calls,
    // preserving last-write-wins semantics across duplicate keys.
    if (name === "style" && expr.type === "ObjectExpression" && expr.properties.every(p =>
      p.type === "ObjectProperty" && !p.computed &&
      (p.key.type === "Identifier" || p.key.type === "StringLiteral" || p.key.type === "NumericLiteral") &&
      p.value.type !== "ObjectPattern" && p.value.type !== "ArrayPattern" &&
      p.value.type !== "RestElement" && p.value.type !== "AssignmentPattern")) {
      const styleKeyOf = (key: t.ObjectProperty["key"]) =>
        key.type === "Identifier" ? key.name : key.type === "StringLiteral" ? key.value : String((key as t.NumericLiteral).value)
      const lastStyleProp = new Map<string, t.ObjectProperty>()
      for (const prop of expr.properties) {
        if (prop.type === "ObjectProperty") lastStyleProp.set(styleKeyOf(prop.key), prop)
      }
      const staticStyleFields: string[] = []
      for (const prop of expr.properties) {
        if (prop.type !== "ObjectProperty") continue
        const keyName = styleKeyOf(prop.key)
        if (lastStyleProp.get(keyName) !== prop) continue
        if (isDynamicExpression(prop.value, ctx, attrScope)) {
          pushDynamicStyleBinding(pending, hostKind, el, keyName, prop.value, attrScope, attr.value, ctx)
        } else {
          const code = emitBinding(prop.value, ctx, false, attr.value)
          const finalCode = prop.value.type === "ObjectExpression" && hoistableStyleObjects.has(keyName)
            ? hoistStaticValue(prop.value, code, attrScope, ctx)
            : code
          staticStyleFields.push(`${propKeyText(keyName)}: ${finalCode}`)
        }
      }
      if (staticStyleFields.length > 0) {
        staticProps.push(`style: { ${staticStyleFields.join(", ")} }`)
      }
      continue
    }

    if (!isDynamicExpression(expr, ctx, attrScope)) {
      const code = emitBinding(expr, ctx, false, attr.value)
      const finalCode = expr.type === "ObjectExpression" && hoistablePropObjects.has(name)
        ? hoistStaticValue(expr, code, attrScope, ctx)
        : code
      staticProps.push(`${propKeyText(name)}: ${finalCode}`)
    } else {
      if (name === "class" || name === "className") hasDynamicClass = true
      pushDynamicPropBinding(pending, hostKind, el, name, expr, attrScope, attr.value, ctx, name === "class" || name === "className")
    }
  }

  if (body) {
    if (body.dynamic) {
      const slot = slotOfHostProp(hostKind, bodyKey)
      if (slot !== undefined) {
        pending.push({ kind: "bindSlot", target: el, slot, code: body.code, sig: rich ? undefined : body.sig })
      } else {
        pending.push({ kind: "bindProp", target: el, key: bodyKey, code: body.code, sig: rich ? undefined : body.sig })
      }
    } else if (hasUserSpread) {
      pending.push({ kind: "raw", code: emitStaticHostPropStmt(hostKind, el, bodyKey, undefined, body.code, undefined, ctx) })
    } else staticProps.push(`${bodyKey}: ${body.code}`)
  }
  const initArg = staticProps.length ? `, { ${staticProps.join(", ")} }` : ""
  const create = twReadCode !== undefined
    ? `${useHelper(ctx, "createTwHost")}(${JSON.stringify(hostKind)}, () => (${twReadCode})${initArg})`
    : merged === undefined
      ? `${useHelper(ctx, "createHost")}(${JSON.stringify(hostKind)}${initArg})`
      : `${useHelper(ctx, "createSpreadHost")}(${JSON.stringify(hostKind)}, ${merged}${body ? `, ${useHelper(ctx, "textContentKeys")}` : ""})`

  const children = textual ? [] : significantChildren(node.children)
  let pendingStatic: string[] = []
  function flushStatic(): void {
    if (pendingStatic.length === 0) return
    pending.push({ kind: "raw", code: `${useHelper(ctx, "append")}(${el}, ${pendingStatic.join(", ")});` })
    pendingStatic = []
  }

  if (!textual && children.length === 0 && explicitChildrenAttr?.value) {
    if (explicitChildrenAttr.value.type === "JSXExpressionContainer" && explicitChildrenAttr.value.expression.type !== "JSXEmptyExpression") {
      const expr = explicitChildrenAttr.value.expression
      const code = emitExpression(expr, ctx)
      if (isDynamicExpression(expr, ctx, ctx.analysis.scopeOf(explicitChildrenAttr.value) ?? elemScope)) {
        pending.push({ kind: "raw", code: `${useHelper(ctx, "insert")}(${el}, () => (${code}));` })
      } else {
        pendingStatic.push(code)
      }
    }
  } else {
    for (const child of children) {
      if (child.type === "JSXElement") {
        pendingStatic.push(emitJsxElement(child, ctx))
      } else if (child.type === "JSXFragment") {
        pendingStatic.push(emitJsxFragment(child, ctx))
      } else {
        const expr = child.expression
        const code = emitExpression(expr, ctx)
        if (isDynamicExpression(expr, ctx, ctx.analysis.scopeOf(child) ?? elemScope)) {
          flushStatic()
          pending.push({ kind: "raw", code: `${useHelper(ctx, "insert")}(${el}, () => (${code}));` })
        } else {
          pendingStatic.push(code)
        }
      }
    }
  }
  flushStatic()

  const statements = materializeStatements(pending, ctx, !hasDynamicClass)
  if (!statements.length) return create
  return `(() => { const ${el} = ${create}; ${statements.join(" ")} return ${el}; })()`
}

function emitComponentElement(node: t.JSXElement, ctx: CompileContext): string {
  ctx.transformed++
  const tag = jsxNameToCode(node.openingElement.name)
  const items = significantChildren(node.children, true)
  // Spaces around JSX views and render functions must not turn structural children into text slots.
  const structural = items.some(child => child.type === "JSXElement" || child.type === "JSXFragment" ||
    (child.type === "JSXExpressionContainer" && (child.expression.type === "ArrowFunctionExpression" || child.expression.type === "FunctionExpression")))
  const children = structural ? items.filter(child => child.type !== "JSXText" || child.value.trim()) : items
  const hasSpread = node.openingElement.attributes.some(attr => attr.type === "JSXSpreadAttribute")
  const keyedPropName = !hasSpread && ctx.resolvedGuardComponents.has(node) ? "when" : undefined
  const collected = collectPropSegments(node, ctx, children.length > 0 ? new Set(["key", "children"]) : new Set(["key"]), undefined, keyedPropName)
  const { segments, setProp } = collected

  if (children.length === 1) {
    const child = children[0]
    const expr = child.type === "JSXExpressionContainer" ? child.expression : child
    if (expr.type === "JSXText") setProp("children", `children: ${JSON.stringify(expr.value)}`)
    else {
      const code = emitExpression(expr, ctx)
      // A render prop is a function value. Other component children are constructed on first read.
      if (expr.type === "ArrowFunctionExpression" || expr.type === "FunctionExpression") setProp("children", `children: ${code}`)
      else setProp("children", `get children() { return ${code} }`)
    }
  } else if (children.length > 1) {
    const parts = children.map(child => {
      if (child.type === "JSXText") return JSON.stringify(child.value)
      if (child.type === "JSXElement") return emitJsxElement(child, ctx)
      if (child.type === "JSXFragment") return emitJsxFragment(child, ctx)
      const code = emitExpression(child.expression, ctx)
      return isDynamicExpression(child.expression, ctx, ctx.analysis.scopeOf(child)) ? `() => (${code})` : code
    })
    setProp("children", `get children() { return [${parts.join(", ")}] }`)
  }

  collected.flush()
  const uVar = freshUntrackedVar(ctx)
  const enter = useHelper(ctx, "enterUntracked")
  const exit = useHelper(ctx, "exitUntracked")
  const zeroArgCall = segments.length === 0 && node.openingElement.name.type === "JSXIdentifier" &&
    ctx.analysis.isZeroParamFunction(tag, ctx.analysis.scopeOf(node))
  const callArgs = zeroArgCall ? "" : mergedProps(segments, collected.hasDynamicSpread, ctx)
  return `(() => { const ${uVar} = ${enter}(); try { return ${tag}(${callArgs}); } finally { ${exit}(${uVar}); } })()`
}

function emitJsxElement(node: t.JSXElement, ctx: CompileContext): string {
  const hostKind = ctx.resolvedHosts.get(node)
  if (hostKind) return emitHostElement(node, hostKind, ctx)
  return emitComponentElement(node, ctx)
}

/** A direct property read has exactly one store dependency and returns the original field value. */
function storeField(node: t.Node, source: string): string | undefined {
  if (node.type !== "ArrowFunctionExpression" && node.type !== "FunctionExpression") return
  if (node.async || node.generator || node.params.length !== 1 || node.params[0].type !== "Identifier") return
  const body = node.body
  let read: t.Node | null | undefined = body.type === "BlockStatement"
    ? body.body.length === 1 && body.body[0].type === "ReturnStatement" ? body.body[0].argument : undefined
    : body
  if (read) read = unwrapExpression(read)
  if (!read || read.type !== "MemberExpression" || read.object.type !== "Identifier" || read.object.name !== node.params[0].name) return
  if (!read.computed && read.property.type === "Identifier") return JSON.stringify(read.property.name)
  if (read.computed && (read.property.type === "StringLiteral" || read.property.type === "NumericLiteral")) return source.slice(read.property.start!, read.property.end!)
}

/**
 * Compile standard Sunglint TSX into Solid-style Setup-once fine-grained host calls
 * (`createHost`, `bindProp`, `bindStyle`, `append`, `insert`, `createComponent`, `mergeProps`, `createSpreadHost`).
 */
export function compileSolidTsx(
  source: string,
  filename: string,
  options: SolidCompileOptions = {},
): SolidCompileResult | undefined {
  const runtimeModule = options.runtimeModule ?? defaultFineRuntime
  const helperModule = options.helperModule ?? (runtimeModule === defaultFineRuntime ? defaultCompilerRuntime : `${runtimeModule}/compiler-runtime`)
  const requireRuntimeImport = options.requireRuntimeImport ?? false

  const isPlainTs = filename.endsWith(".ts")
  if (isPlainTs ? !source.includes("useStore") : !source.includes("<") && !source.includes("useStore")) return undefined

  const pragmaMatch = /@jsxImportSource\s+(\S+)/.exec(source)
  if (pragmaMatch && pragmaMatch[1] !== runtimeModule) return undefined

  let ast: t.File
  try {
    ast = parse(source, {
      sourceType: "module",
      sourceFilename: filename,
      plugins: isPlainTs ? ["typescript"] : ["typescript", "jsx"],
    })
  } catch {
    return undefined
  }

  const hostByLocal = new Map<string, HostKind>()
  const guardLocals = new Set<string>()
  const controlFlowNamespaces = new Set<string>()
  const storeLocals = new Set<string>()
  const twMergeLocals = new Set<string>()
  const runtimeNamespaces = new Set<string>()
  const viewNamespaces = new Set<string>()
  const analysis = new StaticScopeAnalyzer(source, runtimeNamespaces)
  const keyed = runtimeModule === defaultFineRuntime && helperModule === defaultCompilerRuntime &&
    source.includes("createSignal") && source.includes("==") ? new KeyedReads(source, runtimeNamespaces) : undefined
  let hasRuntimeImport = pragmaMatch?.[1] === runtimeModule

  for (const stmt of ast.program.body) {
    if (stmt.type !== "ImportDeclaration" || stmt.importKind === "type") continue
    const runtime = stmt.source.value === runtimeModule
    const isTwRuntime = stmt.source.value === "@sunglint/tailwind/runtime"
    if (!runtime && !isTwRuntime) continue
    hasRuntimeImport ||= runtime
    for (const spec of stmt.specifiers) {
      if (runtime && spec.type === "ImportNamespaceSpecifier" && runtimeModule === defaultFineRuntime) runtimeNamespaces.add(spec.local.name)
      if (spec.type !== "ImportSpecifier" || spec.importKind === "type") continue
      const imported = spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value
      const local = spec.local.name
      if (!runtime) {
        if (imported === "mergeTwHostProps") {
          twMergeLocals.add(local)
          keyed?.merges.add(local)
        } else if (imported === "readTwVariant") {
          keyed?.variantReaders.add(local)
        } else if (imported === "twTok" || imported === "twBox" || imported === "twStyle") {
          keyed?.pureConstructors.add(local)
          analysis.registerPureRuntimeImport(local, imported)
        }
        continue
      }
      if (imported === "createSignal") keyed?.factories.add(local)
      const kind = hostKinds.get(imported)
      if (kind !== undefined) hostByLocal.set(local, kind)
      if (imported === "Views" && runtimeModule === defaultFineRuntime) viewNamespaces.add(local)
      if (KNOWN_PURE_RUNTIME_EXPORTS.has(imported)) analysis.registerPureRuntimeImport(local, imported)
      if (imported === "Show" || imported === "Match") guardLocals.add(local)
      if (imported === "ControlFlow" && runtimeModule === defaultFineRuntime) controlFlowNamespaces.add(local)
      if (imported === "For" || imported === "Index" || imported === "LazyList" || imported === "ControlFlow") {
        analysis.registerControlFlowImport(local, imported)
      }
      if (imported === "useStore" && runtimeModule === defaultFineRuntime) storeLocals.add(local)
    }
  }

  if (requireRuntimeImport && !hasRuntimeImport) return undefined

  const topLevelEdits: t.Node[] = []
  const usedNames = new Set<string>()
  const resolvedHosts = new Map<t.JSXElement, HostKind>()
  const resolvedGuardComponents = new Set<t.JSXElement>()
  const containsEdits = new Set<t.Node>()
  const storeFields = new Map<t.Node, string>()
  let jsxDepth = 0

  walkScoped(ast, {
    enter(node, scope, parent, key) {
      if (node.type === "Identifier") usedNames.add(node.name)
      keyed?.enter(node, scope)
      analysis.enter(node, scope, parent, key)
      if (node.type === "JSXElement") {
        if (jsxDepth === 0) topLevelEdits.push(node)
        jsxDepth++
        const name = node.openingElement.name
        if (name.type === "JSXIdentifier") {
          const hostKind = hostByLocal.get(name.name)
          if (hostKind && !scope.isShadowed(name.name)) resolvedHosts.set(node, hostKind)
          else if (guardLocals.has(name.name) && !scope.isShadowed(name.name)) resolvedGuardComponents.add(node)
        } else if (name.type === "JSXMemberExpression") {
          const owner = name.object
          const propName = name.property.name
          const namespace = owner.type === "JSXIdentifier"
            ? (runtimeNamespaces.has(owner.name) || viewNamespaces.has(owner.name)) && owner.name
            : owner.property.name === "Views" && owner.object.type === "JSXIdentifier" &&
              runtimeNamespaces.has(owner.object.name) && owner.object.name
          const hostKind = hostKinds.get(propName)
          if (namespace && isTextHost(hostKind) && !scope.isShadowed(namespace)) resolvedHosts.set(node, hostKind)
          else if ((propName === "Show" || propName === "Match") && owner.type === "JSXIdentifier" &&
              (runtimeNamespaces.has(owner.name) || controlFlowNamespaces.has(owner.name)) && !scope.isShadowed(owner.name)) {
            resolvedGuardComponents.add(node)
          }
        }
      } else if (node.type === "JSXFragment") {
        if (jsxDepth === 0) topLevelEdits.push(node)
        jsxDepth++
      } else if (node.type === "CallExpression") {
        const { callee } = node
        let storeBinding: string | undefined
        if (callee.type === "Identifier") {
          if (storeLocals.has(callee.name)) storeBinding = callee.name
        } else if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" &&
            callee.property.name === "useStore" && callee.object.type === "Identifier" && runtimeNamespaces.has(callee.object.name)) {
          storeBinding = callee.object.name
        }
        if (storeBinding && !scope.isShadowed(storeBinding) && node.arguments.length === 2 &&
            node.arguments[0].type !== "SpreadElement" && !node.typeArguments) {
          const selector = node.arguments[1]
          const field = storeField(selector, source)
          if (field !== undefined) {
            storeFields.set(selector, field)
            containsEdits.add(selector)
            if (!jsxDepth) topLevelEdits.push(selector)
          }
        }
      }
    },
    exit(node, _scope, parent) {
      if (node.type === "JSXElement" || node.type === "JSXFragment") {
        jsxDepth--
        containsEdits.add(node)
      }
      if (parent && containsEdits.has(node)) containsEdits.add(parent)
    },
  })

  if (topLevelEdits.length === 0) return undefined
  analysis.finalize()

  const ctx: CompileContext = {
    source, keyed, analysis, usedNames,
    containsEdits,
    storeFields,
    resolvedHosts,
    resolvedGuardComponents,
    twMergeLocals,
    helperAliases: new Map(),
    hoistTemplates: options.hoistTemplates ?? true,
    hoistedTemplates: [],
    hoistedConsts: [],
    nextTemplateId: 0,
    nextConstId: 0,
    nextUntrackedId: 0,
    nextTreeId: 0,
    nextId: 0,
    transformed: 0,
  }

  const magic = new MagicString(source)
  for (const node of topLevelEdits) {
    magic.overwrite(node.start!, node.end!, emitExpression(node, ctx))
  }

  let lastImport: t.ImportDeclaration | undefined
  for (const stmt of ast.program.body) {
    if (stmt.type === "ImportDeclaration") lastImport = stmt
  }

  const allHoisted = [...ctx.hoistedConsts, ...ctx.hoistedTemplates]
  const hoistedBlock = allHoisted.length > 0 ? `${allHoisted.join("\n")}\n` : ""
  let importHeader = ""
  if (ctx.helperAliases.size > 0) {
    const specifiers = [...ctx.helperAliases.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, alias]) => `${name} as ${alias}`)
      .join(", ")
    importHeader = `import { ${specifiers} } from ${JSON.stringify(helperModule)};\n`
  }

  if (hoistedBlock) {
    if (lastImport) {
      if (importHeader) magic.prepend(importHeader)
      magic.appendRight(lastImport.end!, `\n${hoistedBlock}`)
    } else {
      magic.prepend(`${importHeader}${hoistedBlock}`)
    }
  } else if (importHeader) {
    magic.prepend(importHeader)
  }

  return {
    code: magic.toString(),
    map: magic.generateMap({ source: filename, hires: true }),
    transformed: ctx.transformed,
  }
}
