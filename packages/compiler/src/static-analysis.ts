import type * as t from "@babel/types"
import { collectPatternNames, significantChildren, unwrapExpression, visitChildren, type LexicalScope } from "@sunglint/tailwind/internal/ast-walk"

/**
 * Known pure helper exports from `@sunglint/ui` (zero reactive reads, deterministic for identical arguments).
 */
export const KNOWN_PURE_RUNTIME_EXPORTS: ReadonlySet<string> = new Set([
  "rawColor",
  "resolvedPaint",
  "withAlpha",
  "mixColors",
  "formatHexColor",
  "colorChannels",
])

/**
 * Known pure color helpers that always produce a solid scalar color string when given constant arguments.
 */
const SOLID_COLOR_PURE_EXPORTS: ReadonlySet<string> = new Set([
  "rawColor",
  "resolvedPaint",
  "withAlpha",
  "mixColors",
  "formatHexColor",
])

const OPAQUE_PURE_EXPORTS: ReadonlySet<string> = new Set([
  "twTok",
  "twBox",
  "twStyle",
])

const PURE_MATH_METHODS: ReadonlySet<string> = new Set([
  "abs", "acos", "acosh", "asin", "asinh", "atan", "atan2", "atanh",
  "cbrt", "ceil", "clz32", "cos", "cosh", "exp", "expm1", "floor", "fround",
  "hypot", "imul", "log", "log10", "log1p", "log2", "max", "min", "pow",
  "round", "sign", "sin", "sinh", "sqrt", "tan", "tanh", "trunc",
])

const PURE_NUMBER_METHODS: ReadonlySet<string> = new Set([
  "isFinite", "isInteger", "isNaN", "isSafeInteger", "parseFloat", "parseInt",
])

const PURE_GLOBAL_FUNCTIONS: ReadonlySet<string> = new Set([
  "isFinite", "isNaN", "parseFloat", "parseInt",
  "encodeURI", "encodeURIComponent", "decodeURI", "decodeURIComponent",
])

const PURE_TRANSPARENT_WRAPPERS: ReadonlySet<string> = new Set([
  "String", "Number", "Boolean", "isFinite", "isNaN", "parseFloat", "parseInt",
  "encodeURI", "encodeURIComponent", "decodeURI", "decodeURIComponent",
])

const PURE_PRIMITIVE_METHODS: ReadonlySet<string> = new Set([
  "toFixed", "toExponential", "toPrecision",
  "trim", "trimStart", "trimEnd", "toUpperCase", "toLowerCase",
  "padStart", "padEnd", "slice", "substring", "charAt", "charCodeAt", "codePointAt",
  "startsWith", "endsWith", "includes", "indexOf", "lastIndexOf", "repeat",
  "replace", "replaceAll", "split", "concat",
])

const PURE_ARRAY_METHODS: ReadonlySet<string> = new Set([
  "join", "slice", "includes", "indexOf", "lastIndexOf", "concat", "at",
])

const MUTATING_ARRAY_METHODS: ReadonlySet<string> = new Set([
  "push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin",
])

const MUTATING_OBJECT_METHODS: ReadonlySet<string> = new Set([
  "assign", "defineProperty", "defineProperties", "setPrototypeOf",
])

const GLOBAL_CONSTANTS: ReadonlySet<string> = new Set(["undefined", "NaN", "Infinity"])

type ConstKind = "primitive" | "plainObject" | "plainArray" | "pureValue" | "unknown"
type FnPurity = "pureScalar" | "pureReadOnly" | "impure"
type FnReturnKind = "primitive" | "solidColor" | "plainData" | "unknown"
type ClosedPropKind = "plainData" | "nonGetterOpaque" | "dynamic"

interface ComponentRecord {
  readonly fact: BindingFact
  readonly fn: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression
  fnScope?: LexicalScope
  readonly propsParamName: string
  readonly callSites: { readonly element: t.JSXElement; readonly scope: LexicalScope }[]
  hasSpreadCallSite: boolean
}

interface BindingFact {
  readonly scope: LexicalScope
  readonly name: string
  readonly isConst: boolean
  readonly isProgram: boolean
  readonly init?: t.Expression
  readonly fnNode?: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression
  /** Plain data binding from `<For>` / `<LazyList>` item or derived from proven plain data. */
  plainData?: boolean
  /** Proven primitive binding (e.g. `<Index>` index parameter or primitive literal `const`). */
  primitive?: boolean
  /** Compile-time constant literal code (safe to inline directly without scope capture or TDZ). */
  inlineLiteralCode?: string
  /** Resolved pure solid color scalar (for `capOfStyleKey("fill", true)`). */
  solidColor?: boolean
  /** Resolved pure numeric scalar (for `capOfStyleKey("radius", true)`). */
  numericScalar?: boolean
  /** True if reassigned or mutated via property write / delete / Object.defineProperty / array mutator. */
  written?: boolean
  mutatedProps?: boolean
  /** True if exported from the module or referenced as a runtime value (not just a JSX tag). */
  exported?: boolean
  escaped?: boolean
  /** Closed intra-module component `props` parameter classification (Phase C3). */
  isClosedComponentProps?: boolean
  closedPropKinds?: Map<string, ClosedPropKind>
  /** Computed during `finalize()`. */
  constKind?: ConstKind
  fnPurity?: FnPurity
  fnReturn?: FnReturnKind
  fnReadsParamProp?: boolean
  /** Imported pure helper name (from `runtimeModule`). */
  pureRuntimeImport?: string
}

export type TemplateHoistTier = "none" | "eager" | "lazy"

function bindingOwnerScope(scope: LexicalScope, name: string): LexicalScope | undefined {
  let cur: LexicalScope | undefined = scope
  while (cur) {
    if (cur.bindings.has(name)) return cur
    cur = cur.parent
  }
  return undefined
}

function rootIdentifierOfMember(node: t.Node): t.Identifier | undefined {
  let cur: t.Node = unwrapExpression(node)
  while (cur.type === "MemberExpression" || cur.type === "OptionalMemberExpression") {
    cur = unwrapExpression(cur.object)
  }
  return cur.type === "Identifier" ? cur : undefined
}

function staticLiteralCode(node: t.Node, source: string): { code: string; kind: "string" | "number" | "boolean" | "null" } | undefined {
  const expr = unwrapExpression(node)
  switch (expr.type) {
    case "StringLiteral":
      return { code: JSON.stringify(expr.value), kind: "string" }
    case "NumericLiteral":
      return { code: source.slice(expr.start!, expr.end!), kind: "number" }
    case "BooleanLiteral":
      return { code: expr.value ? "true" : "false", kind: "boolean" }
    case "NullLiteral":
      return { code: "null", kind: "null" }
    case "TemplateLiteral":
      if (expr.expressions.length === 0) {
        return { code: JSON.stringify(expr.quasis[0].value.cooked ?? expr.quasis[0].value.raw), kind: "string" }
      }
      return undefined
    case "UnaryExpression":
      if ((expr.operator === "-" || expr.operator === "+") && expr.argument.type === "NumericLiteral") {
        return { code: `${expr.operator}${source.slice(expr.argument.start!, expr.argument.end!)}`, kind: "number" }
      }
      if (expr.operator === "!" && expr.argument.type === "BooleanLiteral") {
        return { code: expr.argument.value ? "false" : "true", kind: "boolean" }
      }
      return undefined
    default:
      return undefined
  }
}

function isSimpleLiteral(node: t.Node): boolean {
  const expr = unwrapExpression(node)
  switch (expr.type) {
    case "StringLiteral":
    case "NumericLiteral":
    case "BooleanLiteral":
    case "NullLiteral":
    case "BigIntLiteral":
    case "RegExpLiteral":
      return true
    case "TemplateLiteral":
      return expr.expressions.length === 0
    case "UnaryExpression":
      return (expr.operator === "-" || expr.operator === "+" || expr.operator === "!" || expr.operator === "void") && isSimpleLiteral(expr.argument)
    default:
      return false
  }
}

function findJsxAttr(node: t.JSXElement, attrName: string): t.JSXAttribute | undefined {
  for (const attr of node.openingElement.attributes) {
    if (attr.type === "JSXAttribute" && attr.name.type === "JSXIdentifier" && attr.name.name === attrName) {
      return attr
    }
  }
  return undefined
}

function extractCallbackExpr(expr: t.Node | null | undefined): t.ArrowFunctionExpression | t.FunctionExpression | undefined {
  if (!expr) return undefined
  const unwrapped = unwrapExpression(expr)
  if (unwrapped.type === "ArrowFunctionExpression" || unwrapped.type === "FunctionExpression") return unwrapped
  return undefined
}

function isNonValueReferenceIdentifier(node: t.Identifier, parent: t.Node | undefined, key: string | undefined): boolean {
  if (!parent) return true
  switch (parent.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ClassDeclaration":
    case "ClassExpression":
      return key === "id" || key === "params"
    case "ArrowFunctionExpression":
      return key === "params"
    case "VariableDeclarator":
      return key === "id"
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "ExportSpecifier":
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
    case "CatchClause":
    case "RestElement":
    case "ArrayPattern":
      return true
    case "AssignmentPattern":
      return key === "left"
    case "ObjectPattern":
      return true
    case "ObjectProperty":
      if (key === "key") return !parent.computed
      return false
    case "MemberExpression":
    case "OptionalMemberExpression":
      return key === "property" && !parent.computed
    case "ObjectMethod":
    case "ClassMethod":
    case "ClassProperty":
    case "ClassPrivateMethod":
    case "ClassPrivateProperty":
      return (key === "key" && !("computed" in parent && parent.computed)) || key === "params"
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
    case "TSTypeAssertion":
      return key !== "expression"
    default:
      return parent.type.startsWith("TS")
  }
}

function staticMemberKey(node: t.MemberExpression | t.OptionalMemberExpression): string | undefined {
  if (!node.computed && node.property.type === "Identifier") return node.property.name
  if (node.computed) {
    const u = unwrapExpression(node.property)
    if (u.type === "StringLiteral") return u.value
    if (u.type === "NumericLiteral") return String(u.value)
  }
  return undefined
}

function meetClosedPropKind(a: ClosedPropKind, b: ClosedPropKind): ClosedPropKind {
  if (a === "dynamic" || b === "dynamic") return "dynamic"
  if (a === "nonGetterOpaque" || b === "nonGetterOpaque") return "nonGetterOpaque"
  return "plainData"
}

/**
 * Intra-module static immutability, `<For>`/`<Index>`/`<LazyList>` parameter semantics,
 * and pure function analyzer for `@sunglint/compiler`.
 *
 * All facts are collected across the full AST before `finalize()`, then queried during emission.
 * Soundness invariant (I-C1): unknown bindings, mutated objects, getters, spreads of unknown
 * objects, and shadowed imports are never classified as static.
 */
export class StaticScopeAnalyzer {
  private readonly facts = new Map<LexicalScope, Map<string, BindingFact>>()
  private readonly scopeIds = new Map<LexicalScope, number>()
  private nextScopeId = 1
  private readonly nodeScopes = new Map<t.Node, LexicalScope>()
  private readonly pendingCallbacks = new Map<t.ArrowFunctionExpression | t.FunctionExpression, { param0?: "plainData"; param1?: "primitive" }>()
  private readonly programFacts: BindingFact[] = []
  private readonly funcFacts: BindingFact[] = []
  private readonly constDeclFacts: BindingFact[] = []
  private readonly componentRecords = new Map<BindingFact, ComponentRecord>()
  private readonly componentByFn = new Map<t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression, ComponentRecord>()
  private readonly pendingJsxCalls: { readonly tagName: string; readonly element: t.JSXElement; readonly scope: LexicalScope }[] = []
  private readonly pendingValueRefs: { readonly name: string; readonly scope: LexicalScope }[] = []
  private readonly exportedNames = new Set<string>()
  private readonly pureRuntimeImports = new Map<string, string>()
  private readonly runtimeNamespaces: ReadonlySet<string>
  private readonly forLocals = new Set<string>()
  private readonly indexLocals = new Set<string>()
  private readonly lazyListLocals = new Set<string>()
  private readonly controlFlowNamespaces = new Set<string>()
  private opaque = false

  constructor(
    private readonly source: string,
    runtimeNamespaces: ReadonlySet<string>,
  ) {
    this.runtimeNamespaces = runtimeNamespaces
  }

  registerPureRuntimeImport(local: string, imported: string): void {
    this.pureRuntimeImports.set(local, imported)
  }

  registerControlFlowImport(local: string, imported: string): void {
    if (imported === "For") this.forLocals.add(local)
    else if (imported === "Index") this.indexLocals.add(local)
    else if (imported === "LazyList") this.lazyListLocals.add(local)
    else if (imported === "ControlFlow") this.controlFlowNamespaces.add(local)
  }

  private ensureFact(scope: LexicalScope, name: string, init?: Partial<BindingFact>): BindingFact {
    let table = this.facts.get(scope)
    if (!table) this.facts.set(scope, table = new Map())
    let fact = table.get(name)
    if (!fact) {
      fact = {
        scope,
        name,
        isConst: init?.isConst ?? false,
        isProgram: scope.isProgram,
        init: init?.init,
        fnNode: init?.fnNode,
        plainData: init?.plainData,
        primitive: init?.primitive,
        pureRuntimeImport: init?.pureRuntimeImport,
      }
      table.set(name, fact)
      if (scope.isProgram) this.programFacts.push(fact)
    }
    return fact
  }

  private lookup(scope: LexicalScope, name: string): BindingFact | undefined {
    const owner = bindingOwnerScope(scope, name)
    if (!owner) return undefined
    return this.facts.get(owner)?.get(name)
  }

  private markWritten(scope: LexicalScope, name: string): void {
    const owner = bindingOwnerScope(scope, name)
    if (!owner) return
    const fact = this.ensureFact(owner, name)
    fact.written = true
  }

  private markMutatedProps(scope: LexicalScope, name: string): void {
    const owner = bindingOwnerScope(scope, name)
    if (!owner) return
    const fact = this.ensureFact(owner, name)
    fact.mutatedProps = true
  }

  private resolveControlFlowKind(node: t.JSXElement, scope: LexicalScope): "For" | "Index" | "LazyList" | undefined {
    const name = node.openingElement.name
    if (name.type === "JSXIdentifier") {
      if (scope.isShadowed(name.name)) return undefined
      if (this.forLocals.has(name.name)) return "For"
      if (this.indexLocals.has(name.name)) return "Index"
      if (this.lazyListLocals.has(name.name)) return "LazyList"
      return undefined
    }
    if (name.type === "JSXMemberExpression") {
      const prop = name.property.name
      if (prop !== "For" && prop !== "Index" && prop !== "LazyList") return undefined
      const owner = name.object
      if (owner.type === "JSXIdentifier") {
        if (scope.isShadowed(owner.name)) return undefined
        if (this.runtimeNamespaces.has(owner.name)) return prop
        if (this.controlFlowNamespaces.has(owner.name) && (prop === "For" || prop === "Index")) return prop
      } else if (owner.property.name === "ControlFlow" && owner.object.type === "JSXIdentifier" &&
          this.runtimeNamespaces.has(owner.object.name) && !scope.isShadowed(owner.object.name) &&
          (prop === "For" || prop === "Index")) {
        return prop
      }
    }
    return undefined
  }

  enter(node: t.Node, scope: LexicalScope, parent?: t.Node, key?: string): void {
    if (node.type === "Program") {
      for (const [local, imported] of this.pureRuntimeImports) {
        const fact = this.ensureFact(scope, local, { isConst: true, pureRuntimeImport: imported })
        fact.fnPurity = "pureScalar"
        fact.fnReturn = SOLID_COLOR_PURE_EXPORTS.has(imported)
          ? "solidColor"
          : OPAQUE_PURE_EXPORTS.has(imported) ? "unknown" : "primitive"
      }
    }

    if (node.type === "ExportNamedDeclaration" && node.exportKind !== "type") {
      if (node.declaration) {
        if (node.declaration.type === "FunctionDeclaration" || node.declaration.type === "ClassDeclaration") {
          if (node.declaration.id) this.exportedNames.add(node.declaration.id.name)
        } else if (node.declaration.type === "VariableDeclaration") {
          for (const decl of node.declaration.declarations) collectPatternNames(decl.id, this.exportedNames)
        }
      }
      for (const spec of node.specifiers) {
        if (spec.type === "ExportSpecifier" && spec.exportKind !== "type") {
          this.exportedNames.add(spec.local.type === "Identifier" ? spec.local.name : spec.local.value)
        }
      }
    } else if (node.type === "ExportDefaultDeclaration") {
      const decl = node.declaration
      if ((decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") && decl.id) {
        this.exportedNames.add(decl.id.name)
      } else if (decl.type === "Identifier") {
        this.exportedNames.add(decl.name)
      }
    }

    if (node.type === "JSXElement" || node.type === "JSXExpressionContainer" || node.type === "JSXFragment") {
      this.nodeScopes.set(node, scope)
    }

    if (node.type === "Identifier") {
      if (node.name === "eval") this.opaque = true
      if (!isNonValueReferenceIdentifier(node, parent, key)) {
        this.pendingValueRefs.push({ name: node.name, scope })
      }
    }

    if (node.type === "JSXElement") {
      const openName = node.openingElement.name
      if (openName.type === "JSXIdentifier") {
        this.pendingJsxCalls.push({ tagName: openName.name, element: node, scope })
      }
      const cf = this.resolveControlFlowKind(node, scope)
      if (cf === "For" || cf === "Index") {
        let cbExpr: t.Node | undefined
        const items = significantChildren(node.children)
        if (items.length === 1 && items[0].type === "JSXExpressionContainer") {
          cbExpr = items[0].expression
        } else {
          const chAttr = findJsxAttr(node, "children")
          if (chAttr?.value?.type === "JSXExpressionContainer") cbExpr = chAttr.value.expression
        }
        const cb = extractCallbackExpr(cbExpr)
        if (cb) {
          this.pendingCallbacks.set(cb, cf === "For" ? { param0: "plainData" } : { param1: "primitive" })
        }
      } else if (cf === "LazyList") {
        const renderAttr = findJsxAttr(node, "renderItem")
        if (renderAttr?.value?.type === "JSXExpressionContainer") {
          const cb = extractCallbackExpr(renderAttr.value.expression)
          if (cb) this.pendingCallbacks.set(cb, { param0: "plainData" })
        }
      }
    }

    if (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") {
      const compRec = this.componentByFn.get(node)
      if (compRec) compRec.fnScope = scope
      const info = this.pendingCallbacks.get(node)
      if (info) {
        if (info.param0 && node.params[0]) {
          const names = new Set<string>()
          collectPatternNames(node.params[0], names)
          for (const n of names) {
            const fact = this.ensureFact(scope, n, { isConst: true, plainData: true })
            fact.plainData = true
          }
        }
        if (info.param1 && node.params[1] && node.params[1].type === "Identifier") {
          const fact = this.ensureFact(scope, node.params[1].name, { isConst: true, primitive: true })
          fact.primitive = true
        }
      }
    }

    if (node.type === "FunctionDeclaration" && !node.declare && node.id && scope.parent) {
      const owner = bindingOwnerScope(scope.parent, node.id.name) ?? scope.parent
      const fact = this.ensureFact(owner, node.id.name, { isConst: true, fnNode: node })
      if (owner.isProgram) this.funcFacts.push(fact)
      this.registerComponentCandidate(fact, node, scope)
    }

    if (node.type === "VariableDeclaration" && !node.declare) {
      const isConst = node.kind === "const"
      for (const decl of node.declarations) {
        if (decl.id.type === "Identifier") {
          const owner = bindingOwnerScope(scope, decl.id.name) ?? scope
          const rawInit = decl.init ? unwrapExpression(decl.init) as t.Expression : undefined
          const fnNode = isConst && rawInit &&
            (rawInit.type === "ArrowFunctionExpression" || rawInit.type === "FunctionExpression")
            ? rawInit : undefined
          const fact = this.ensureFact(owner, decl.id.name, { isConst, init: rawInit, fnNode })
          if (!isConst) {
            fact.written = true
          } else {
            this.constDeclFacts.push(fact)
            if (fnNode && owner.isProgram) this.funcFacts.push(fact)
            if (fnNode) this.registerComponentCandidate(fact, fnNode, undefined)
          }
        } else if (isConst && decl.init && (decl.id.type === "ObjectPattern" || decl.id.type === "ArrayPattern")) {
          this.recordDestructuredConst(decl.id, decl.init, scope)
        } else {
          const names = new Set<string>()
          collectPatternNames(decl.id, names)
          for (const n of names) this.markWritten(scope, n)
        }
      }
    }

    // Track mutations on bindings and their properties.
    if (node.type === "AssignmentExpression") {
      if (node.left.type === "MemberExpression") {
        const root = rootIdentifierOfMember(node.left)
        if (root) this.markMutatedProps(scope, root.name)
      } else {
        const names = new Set<string>()
        collectPatternNames(node.left, names)
        for (const n of names) this.markWritten(scope, n)
      }
    } else if (node.type === "UpdateExpression") {
      if (node.argument.type === "MemberExpression") {
        const root = rootIdentifierOfMember(node.argument)
        if (root) this.markMutatedProps(scope, root.name)
      } else if (node.argument.type === "Identifier") {
        this.markWritten(scope, node.argument.name)
      }
    } else if (node.type === "UnaryExpression" && node.operator === "delete") {
      const arg = unwrapExpression(node.argument)
      if (arg.type === "MemberExpression") {
        const root = rootIdentifierOfMember(arg)
        if (root) this.markMutatedProps(scope, root.name)
      }
    } else if (node.type === "ForInStatement" || node.type === "ForOfStatement") {
      if (node.left.type !== "VariableDeclaration") {
        const names = new Set<string>()
        collectPatternNames(node.left, names)
        for (const n of names) this.markWritten(scope, n)
      }
    } else if (node.type === "CallExpression") {
      this.checkMutatingCall(node, scope)
    }
  }

  private recordDestructuredConst(pattern: t.ObjectPattern | t.ArrayPattern, init: t.Expression, scope: LexicalScope): void {
    const names = new Set<string>()
    collectPatternNames(pattern, names)
    // Only mark destructured names derived from a plainData source if there are no default values that might call signals.
    let hasDefault = false
    const check = (p: t.Node): void => {
      if (p.type === "AssignmentPattern") { hasDefault = true; return }
      visitChildren(p, child => check(child))
    }
    check(pattern)
    if (hasDefault) return
    const unwrappedInit = unwrapExpression(init) as t.Expression
    for (const n of names) {
      const owner = bindingOwnerScope(scope, n) ?? scope
      const fact = this.ensureFact(owner, n, { isConst: true, init: unwrappedInit })
      // Tag via a special marker: derived from destructuring `unwrappedInit`.
      this.destructuredFrom.set(fact, unwrappedInit)
      this.constDeclFacts.push(fact)
    }
  }

  private readonly destructuredFrom = new Map<BindingFact, t.Expression>()

  private checkMutatingCall(node: t.CallExpression, scope: LexicalScope): void {
    const callee = unwrapExpression(node.callee)
    if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") return
    const prop = callee.property.name
    const obj = unwrapExpression(callee.object)
    if (obj.type === "Identifier" && !scope.has(obj.name)) {
      if ((obj.name === "Object" && MUTATING_OBJECT_METHODS.has(prop)) ||
          (obj.name === "Reflect" && (prop === "set" || prop === "defineProperty" || prop === "deleteProperty" || prop === "setPrototypeOf"))) {
        const target = node.arguments[0]
        if (target && target.type !== "SpreadElement") {
          const root = rootIdentifierOfMember(target)
          if (root) this.markMutatedProps(scope, root.name)
        }
      }
    }
    if (MUTATING_ARRAY_METHODS.has(prop)) {
      const root = rootIdentifierOfMember(obj)
      if (root) this.markMutatedProps(scope, root.name)
    }
  }

  private registerComponentCandidate(
    fact: BindingFact,
    fn: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression,
    fnScope: LexicalScope | undefined,
  ): void {
    if (fn.async || fn.generator || fn.params.length !== 1 || fn.params[0].type !== "Identifier") return
    const rec: ComponentRecord = {
      fact,
      fn,
      fnScope,
      propsParamName: fn.params[0].name,
      callSites: [],
      hasSpreadCallSite: false,
    }
    this.componentRecords.set(fact, rec)
    this.componentByFn.set(fn, rec)
  }

  private resolveClosedComponentCallSites(): ComponentRecord[] {
    for (const fact of this.programFacts) {
      if (this.exportedNames.has(fact.name)) fact.exported = true
    }
    for (const ref of this.pendingValueRefs) {
      const fact = this.lookup(ref.scope, ref.name)
      if (fact) fact.escaped = true
    }
    for (const call of this.pendingJsxCalls) {
      const fact = this.lookup(call.scope, call.tagName)
      if (!fact) continue
      const rec = this.componentRecords.get(fact)
      if (!rec) continue
      if (call.element.openingElement.attributes.some(a => a.type === "JSXSpreadAttribute")) {
        rec.hasSpreadCallSite = true
      } else {
        rec.callSites.push({ element: call.element, scope: call.scope })
      }
    }

    const eligible: ComponentRecord[] = []
    for (const rec of this.componentRecords.values()) {
      const { fact, fnScope, propsParamName } = rec
      if (!fnScope || fact.exported || fact.written || fact.escaped || rec.hasSpreadCallSite || rec.callSites.length === 0) {
        continue
      }
      const propsFact = this.ensureFact(fnScope, propsParamName, { isConst: true })
      if (propsFact.written) continue
      propsFact.isClosedComponentProps = true
      propsFact.closedPropKinds = new Map()
      eligible.push(rec)
    }
    return eligible
  }

  private evaluateClosedComponent(rec: ComponentRecord): boolean {
    const propsFact = this.facts.get(rec.fnScope!)?.get(rec.propsParamName)
    if (!propsFact?.closedPropKinds) return false

    const nextKinds = new Map<string, ClosedPropKind>()
    const meetKey = (key: string, kind: ClosedPropKind): void => {
      const prev = nextKinds.get(key)
      nextKinds.set(key, prev === undefined ? kind : meetClosedPropKind(prev, kind))
    }

    for (const { element, scope } of rec.callSites) {
      const items = significantChildren(element.children, true)
      const structural = items.some(child => child.type === "JSXElement" || child.type === "JSXFragment" ||
        (child.type === "JSXExpressionContainer" && (child.expression.type === "ArrowFunctionExpression" || child.expression.type === "FunctionExpression")))
      const children = structural ? items.filter(child => child.type !== "JSXText" || child.value.trim()) : items
      const hasBodyChildren = children.length > 0

      if (hasBodyChildren) {
        if (children.length === 1) {
          const child = children[0]
          const expr = child.type === "JSXExpressionContainer" ? child.expression : child
          if (expr.type === "JSXText") meetKey("children", "plainData")
          else if (expr.type === "ArrowFunctionExpression" || expr.type === "FunctionExpression") meetKey("children", "nonGetterOpaque")
          else meetKey("children", "dynamic")
        } else {
          meetKey("children", "dynamic")
        }
      }

      // Resolve last-write-wins attribute per key at this call site.
      const lastAttr = new Map<string, t.JSXAttribute>()
      for (const attr of element.openingElement.attributes) {
        if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") continue
        const name = attr.name.name
        if (name === "key" || (hasBodyChildren && name === "children")) continue
        lastAttr.set(name, attr)
      }

      for (const [name, attr] of lastAttr) {
        if (attr.value == null || attr.value.type === "StringLiteral") {
          meetKey(name, "plainData")
          continue
        }
        if (attr.value.type !== "JSXExpressionContainer" || attr.value.expression.type === "JSXEmptyExpression") continue
        const expr = attr.value.expression
        const attrScope = this.nodeScopes.get(attr.value) ?? scope
        if (this.isDynamic(expr, attrScope, true)) {
          meetKey(name, "dynamic")
        } else if (this.isPlainDataExpr(expr, attrScope)) {
          meetKey(name, "plainData")
        } else {
          meetKey(name, "nonGetterOpaque")
        }
      }
    }

    const prev = propsFact.closedPropKinds
    let changed = prev.size !== nextKinds.size
    if (!changed) {
      for (const [k, v] of nextKinds) {
        if (prev.get(k) !== v) { changed = true; break }
      }
    }
    if (changed) propsFact.closedPropKinds = nextKinds
    return changed
  }

  /** Run fixed-point classification over all `const` declarations, module-level functions, and closed components. */
  finalize(): void {
    if (this.opaque) return

    // Step 1: Seed inlineable primitive literals and resolve closed intra-module component call sites.
    for (const fact of this.constDeclFacts) {
      if (!fact.isConst || fact.written || !fact.init || this.destructuredFrom.has(fact)) continue
      const lit = staticLiteralCode(fact.init, this.source)
      if (lit) {
        fact.constKind = "primitive"
        fact.primitive = true
        fact.inlineLiteralCode = lit.code
        if (lit.kind === "number") fact.numericScalar = true
      }
    }
    const closedComponents = this.resolveClosedComponentCallSites()

    // Step 2: Fixed-point loop alternating const-value, pure-function, and closed-component prop classification.
    // Initialize closed components conservatively from call sites first so omitted/dynamic props are seeded immediately.
    for (const rec of closedComponents) this.evaluateClosedComponent(rec)

    for (let iter = 0; iter < 8; iter++) {
      let changed = false

      for (const fact of this.constDeclFacts) {
        if (!fact.isConst || fact.written || fact.mutatedProps || !fact.init) continue
        if (fact.fnNode) continue

        const destructSource = this.destructuredFrom.get(fact)
        if (destructSource) {
          if (!fact.plainData && this.isPlainDataExpr(destructSource, fact.scope)) {
            fact.plainData = true
            fact.constKind = "pureValue"
            changed = true
          }
          continue
        }

        const prevKind = fact.constKind
        const prevPlain = fact.plainData
        const prevSolid = fact.solidColor
        const prevNum = fact.numericScalar

        const res = this.classifyConstInit(fact.init, fact.scope)
        if (res.kind !== "unknown") {
          fact.constKind = res.kind
          if (res.kind === "primitive") fact.primitive = true
          if (res.plainData) fact.plainData = true
          if (res.solidColor) fact.solidColor = true
          if (res.numericScalar) fact.numericScalar = true
        }
        if (fact.constKind !== prevKind || fact.plainData !== prevPlain ||
            fact.solidColor !== prevSolid || fact.numericScalar !== prevNum) {
          changed = true
        }
      }

      for (const fact of this.funcFacts) {
        if (fact.written || !fact.fnNode) continue
        const prevPurity = fact.fnPurity
        const prevReturn = fact.fnReturn
        const analysis = this.analyzeModuleFunction(fact.fnNode, fact.scope)
        if (analysis.purity !== "impure") {
          fact.fnPurity = analysis.purity
          fact.fnReturn = analysis.returnKind
        }
        if (fact.fnPurity !== prevPurity || fact.fnReturn !== prevReturn) {
          changed = true
        }
      }

      for (const rec of closedComponents) {
        if (this.evaluateClosedComponent(rec)) changed = true
      }

      if (!changed) break
    }
  }

  private classifyConstInit(
    node: t.Node,
    scope: LexicalScope,
  ): { kind: ConstKind; plainData: boolean; solidColor: boolean; numericScalar: boolean } {
    const expr = unwrapExpression(node)
    if (isSimpleLiteral(expr)) {
      const lit = staticLiteralCode(expr, this.source)
      return {
        kind: "primitive",
        plainData: true,
        solidColor: lit?.kind === "string",
        numericScalar: lit?.kind === "number",
      }
    }
    if (expr.type === "Identifier") {
      if (!scope.has(expr.name) && GLOBAL_CONSTANTS.has(expr.name)) {
        return { kind: "primitive", plainData: true, solidColor: false, numericScalar: expr.name === "NaN" || expr.name === "Infinity" }
      }
      const f = this.lookup(scope, expr.name)
      if (!f || f.written || f.mutatedProps) return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
      if (f.constKind && f.constKind !== "unknown") {
        return { kind: f.constKind, plainData: Boolean(f.plainData || f.constKind !== "pureValue"), solidColor: Boolean(f.solidColor), numericScalar: Boolean(f.numericScalar) }
      }
      if (f.plainData) return { kind: "pureValue", plainData: true, solidColor: false, numericScalar: false }
      if (f.primitive) return { kind: "primitive", plainData: true, solidColor: false, numericScalar: Boolean(f.numericScalar) }
      return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
    }
    if (expr.type === "ObjectExpression") {
      for (const prop of expr.properties) {
        if (prop.type === "SpreadElement") {
          if (!this.isPlainDataExpr(prop.argument, scope)) return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
          continue
        }
        if (prop.type !== "ObjectProperty") return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
        if (prop.computed && this.isDynamic(prop.key, scope, false)) return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
        if (this.isDynamic(prop.value, scope, false)) return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
        // Every nested value must itself be plain (no getters inside nested objects) so deep member chains stay sound.
        if (!this.isPlainDataExpr(prop.value, scope)) return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
      }
      return { kind: "plainObject", plainData: true, solidColor: false, numericScalar: false }
    }
    if (expr.type === "ArrayExpression") {
      for (const el of expr.elements) {
        if (el === null) continue
        const target = el.type === "SpreadElement" ? el.argument : el
        if (this.isDynamic(target, scope, false) || !this.isPlainDataExpr(target, scope)) {
          return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
        }
      }
      return { kind: "plainArray", plainData: true, solidColor: false, numericScalar: false }
    }
    if (expr.type === "CallExpression") {
      const callInfo = this.classifyPureCall(expr, scope)
      if (!callInfo) return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
      if (callInfo.returnKind === "solidColor") return { kind: "primitive", plainData: true, solidColor: true, numericScalar: false }
      if (callInfo.returnKind === "primitive") return { kind: "primitive", plainData: true, solidColor: false, numericScalar: callInfo.numericScalar }
      if (callInfo.returnKind === "plainData") return { kind: "pureValue", plainData: true, solidColor: false, numericScalar: false }
      return { kind: "pureValue", plainData: false, solidColor: false, numericScalar: false }
    }
    if (expr.type === "MemberExpression" || expr.type === "OptionalMemberExpression") {
      if (this.isPlainDataMember(expr, scope)) {
        const solid = this.isStaticSolidColorMember(expr, scope)
        const num = this.isStaticNumericMember(expr, scope)
        return { kind: "pureValue", plainData: true, solidColor: solid, numericScalar: num }
      }
      return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
    }
    if (expr.type === "TemplateLiteral") {
      if (expr.expressions.every(e => !this.isDynamic(e, scope, false))) {
        return { kind: "primitive", plainData: true, solidColor: false, numericScalar: false }
      }
      return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
    }
    if (expr.type === "BinaryExpression" || expr.type === "LogicalExpression") {
      if (!this.isDynamic(expr.left, scope, false) && !this.isDynamic(expr.right, scope, false)) {
        const bothPlain = this.isPlainDataExpr(expr.left, scope) && this.isPlainDataExpr(expr.right, scope)
        const isNumOp = expr.type === "BinaryExpression" && ["-", "*", "/", "%", "**", "<<", ">>", ">>>", "&", "|", "^"].includes(expr.operator)
        return { kind: isNumOp ? "primitive" : "pureValue", plainData: bothPlain || isNumOp, solidColor: false, numericScalar: isNumOp }
      }
      return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
    }
    if (expr.type === "ConditionalExpression") {
      if (!this.isDynamic(expr.test, scope, false) && !this.isDynamic(expr.consequent, scope, false) && !this.isDynamic(expr.alternate, scope, false)) {
        const plain = this.isPlainDataExpr(expr.consequent, scope) && this.isPlainDataExpr(expr.alternate, scope)
        return { kind: "pureValue", plainData: plain, solidColor: false, numericScalar: false }
      }
      return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
    }
    return { kind: "unknown", plainData: false, solidColor: false, numericScalar: false }
  }

  private isStaticSolidColorMember(node: t.MemberExpression | t.OptionalMemberExpression, scope: LexicalScope): boolean {
    if (node.computed || node.property.type !== "Identifier") return false
    const obj = unwrapExpression(node.object)
    if (obj.type !== "Identifier") return false
    const fact = this.lookup(scope, obj.name)
    if (!fact || fact.written || fact.mutatedProps || fact.constKind !== "plainObject" || !fact.init || fact.init.type !== "ObjectExpression") {
      return false
    }
    for (const p of fact.init.properties) {
      if (p.type !== "ObjectProperty" || p.computed) continue
      const key = p.key.type === "Identifier" ? p.key.name : p.key.type === "StringLiteral" ? p.key.value : undefined
      if (key === node.property.name) return this.isStaticSolidColor(p.value, fact.scope)
    }
    return false
  }

  private isStaticNumericMember(node: t.MemberExpression | t.OptionalMemberExpression, scope: LexicalScope): boolean {
    if (node.computed || node.property.type !== "Identifier") return false
    const obj = unwrapExpression(node.object)
    if (obj.type !== "Identifier") return false
    const fact = this.lookup(scope, obj.name)
    if (!fact || fact.written || fact.mutatedProps || fact.constKind !== "plainObject" || !fact.init || fact.init.type !== "ObjectExpression") {
      return false
    }
    for (const p of fact.init.properties) {
      if (p.type !== "ObjectProperty" || p.computed) continue
      const key = p.key.type === "Identifier" ? p.key.name : p.key.type === "StringLiteral" ? p.key.value : undefined
      if (key === node.property.name) return this.isStaticNumeric(p.value, fact.scope)
    }
    return false
  }

  private isPlainDataExpr(node: t.Node, scope: LexicalScope): boolean {
    const expr = unwrapExpression(node)
    if (isSimpleLiteral(expr)) return true
    if (expr.type === "TemplateLiteral") return expr.expressions.every(e => !this.isDynamic(e, scope, false))
    if (expr.type === "Identifier") {
      if (!scope.has(expr.name) && GLOBAL_CONSTANTS.has(expr.name)) return true
      const f = this.lookup(scope, expr.name)
      return Boolean(f && !f.written && !f.mutatedProps && (f.plainData || f.primitive || f.constKind === "primitive" || f.constKind === "plainObject" || f.constKind === "plainArray"))
    }
    if (expr.type === "MemberExpression" || expr.type === "OptionalMemberExpression") {
      return this.isPlainDataMember(expr, scope)
    }
    if (expr.type === "ObjectExpression") {
      return expr.properties.every(p =>
        p.type === "SpreadElement" ? this.isPlainDataExpr(p.argument, scope)
          : p.type === "ObjectProperty" && (!p.computed || !this.isDynamic(p.key, scope, false)) && this.isPlainDataExpr(p.value, scope))
    }
    if (expr.type === "ArrayExpression") {
      return expr.elements.every(el => el === null || this.isPlainDataExpr(el.type === "SpreadElement" ? el.argument : el, scope))
    }
    if (expr.type === "CallExpression") {
      const info = this.classifyPureCall(expr, scope)
      return Boolean(info && (info.returnKind === "primitive" || info.returnKind === "solidColor" || info.returnKind === "plainData"))
    }
    if (expr.type === "BinaryExpression" || expr.type === "LogicalExpression") {
      return this.isPlainDataExpr(expr.left, scope) && this.isPlainDataExpr(expr.right, scope)
    }
    if (expr.type === "ConditionalExpression") {
      return !this.isDynamic(expr.test, scope, false) && this.isPlainDataExpr(expr.consequent, scope) && this.isPlainDataExpr(expr.alternate, scope)
    }
    if (expr.type === "UnaryExpression") {
      return !this.isDynamic(expr.argument, scope, false)
    }
    return false
  }

  private classifyClosedComponentMember(
    node: t.MemberExpression | t.OptionalMemberExpression,
    scope: LexicalScope,
  ): ClosedPropKind | undefined {
    const chain: (t.MemberExpression | t.OptionalMemberExpression)[] = []
    let cur: t.Node = node
    while (cur.type === "MemberExpression" || cur.type === "OptionalMemberExpression") {
      chain.push(cur)
      cur = unwrapExpression(cur.object)
    }
    if (cur.type !== "Identifier") return undefined
    const fact = this.lookup(scope, cur.name)
    if (!fact || !fact.isClosedComponentProps || fact.written || !fact.closedPropKinds) return undefined
    const first = chain[chain.length - 1]
    const firstKey = staticMemberKey(first)
    if (firstKey === undefined || firstKey in Object.prototype) return "dynamic"
    const propKind = fact.closedPropKinds.get(firstKey) ?? "plainData"
    if (propKind === "dynamic") return "dynamic"
    if (propKind === "nonGetterOpaque") {
      return chain.length === 1 ? "nonGetterOpaque" : "dynamic"
    }
    // `propKind === "plainData"`: every computed key higher up the chain must also be non-dynamic.
    for (let i = 0; i < chain.length - 1; i++) {
      const link = chain[i]
      if (link.computed && this.isDynamic(link.property, scope, false)) return "dynamic"
    }
    return "plainData"
  }

  private isPlainDataMember(node: t.MemberExpression | t.OptionalMemberExpression, scope: LexicalScope): boolean {
    if (node.computed && this.isDynamic(node.property, scope, false)) return false
    const closed = this.classifyClosedComponentMember(node, scope)
    if (closed !== undefined) return closed === "plainData"
    const obj = unwrapExpression(node.object)
    if (obj.type === "Identifier" && !scope.has(obj.name) && obj.name === "Math") return !node.computed
    return this.isPlainDataExpr(obj, scope)
  }

  private isNonDynamicMember(node: t.MemberExpression | t.OptionalMemberExpression, scope: LexicalScope): boolean {
    if (node.computed && this.isDynamic(node.property, scope, false)) return false
    const closed = this.classifyClosedComponentMember(node, scope)
    if (closed !== undefined) return closed !== "dynamic"
    const obj = unwrapExpression(node.object)
    if (obj.type === "Identifier" && !scope.has(obj.name) && obj.name === "Math") return !node.computed
    return this.isPlainDataExpr(obj, scope)
  }

  private classifyPureCall(
    node: t.CallExpression,
    scope: LexicalScope,
  ): { returnKind: FnReturnKind; numericScalar: boolean } | undefined {
    const callee = unwrapExpression(node.callee)

    // Check args first: spreads are conservatively dynamic unless plain array; all args must be non-dynamic.
    for (const arg of node.arguments) {
      if (arg.type === "SpreadElement") return undefined
      if (this.isDynamic(arg, scope, false)) return undefined
    }

    // 1. Direct identifier call (imported pure helper, builtin global, or module-level pure function)
    if (callee.type === "Identifier") {
      if (!scope.has(callee.name)) {
        if (PURE_GLOBAL_FUNCTIONS.has(callee.name)) {
          const isNum = callee.name === "parseFloat" || callee.name === "parseInt"
          return { returnKind: "primitive", numericScalar: isNum }
        }
        return undefined
      }
      const fact = this.lookup(scope, callee.name)
      if (!fact || fact.written) return undefined
      if (fact.fnPurity === "pureScalar") {
        return { returnKind: fact.fnReturn ?? "unknown", numericScalar: false }
      }
      if (fact.fnPurity === "pureReadOnly") {
        // Soundness: pureReadOnly functions read properties off their params; only pure when every arg is plainData!
        if (node.arguments.every(arg => this.isPlainDataExpr(arg, scope))) {
          return { returnKind: fact.fnReturn ?? "unknown", numericScalar: false }
        }
      }
      return undefined
    }

    // 2. Member call (`UI.rawColor(...)`, `Math.max(...)`, `Number.isFinite(...)`, `Array.isArray(...)`, primitive/array pure methods)
    if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
      const prop = callee.property.name
      const obj = unwrapExpression(callee.object)

      // Namespace runtime pure helper (`UI.rawColor(...)`)
      if (obj.type === "Identifier" && this.runtimeNamespaces.has(obj.name) && !scope.isShadowed(obj.name) && KNOWN_PURE_RUNTIME_EXPORTS.has(prop)) {
        return {
          returnKind: SOLID_COLOR_PURE_EXPORTS.has(prop) ? "solidColor" : "primitive",
          numericScalar: false,
        }
      }

      // Standard JS pure statics (`Math.*`, `Number.*`, `Array.isArray`)
      if (obj.type === "Identifier" && !scope.has(obj.name)) {
        if (obj.name === "Math" && PURE_MATH_METHODS.has(prop)) return { returnKind: "primitive", numericScalar: true }
        if (obj.name === "Number" && PURE_NUMBER_METHODS.has(prop)) return { returnKind: "primitive", numericScalar: prop === "parseFloat" || prop === "parseInt" }
        if (obj.name === "Array" && prop === "isArray") return { returnKind: "primitive", numericScalar: false }
      }

      // Pure methods on proven primitive/plain values (e.g. `num.toFixed(2)`, `str.toUpperCase()`, `constArr.join(",")`)
      if (PURE_PRIMITIVE_METHODS.has(prop) && this.isPlainDataExpr(obj, scope)) {
        return { returnKind: "primitive", numericScalar: prop === "indexOf" || prop === "lastIndexOf" || prop === "charCodeAt" }
      }
      if (PURE_ARRAY_METHODS.has(prop) && this.isPlainDataExpr(obj, scope)) {
        return { returnKind: prop === "slice" || prop === "concat" || prop === "at" ? "plainData" : "primitive", numericScalar: prop === "indexOf" || prop === "lastIndexOf" }
      }
    }

    return undefined
  }

  /**
   * Statically verify that a module-level function cannot read signals/memos/getters/mutable state.
   */
  private analyzeModuleFunction(
    fn: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression,
    outerScope: LexicalScope,
  ): { purity: FnPurity; returnKind: FnReturnKind } {
    if (fn.async || fn.generator) return { purity: "impure", returnKind: "unknown" }

    const paramNames = new Set<string>()
    for (const p of fn.params) {
      if (p.type === "Identifier") paramNames.add(p.name)
      else if (p.type === "AssignmentPattern" && p.left.type === "Identifier") {
        paramNames.add(p.left.name)
        if (!isSimpleLiteral(p.right)) return { purity: "impure", returnKind: "unknown" }
      } else {
        return { purity: "impure", returnKind: "unknown" }
      }
    }

    let readsParamProp = false
    let impure = false
    const localConsts = new Set<string>()
    const returnKinds: FnReturnKind[] = []

    const checkExpr = (raw: t.Node): FnReturnKind => {
      if (impure) return "unknown"
      const expr = unwrapExpression(raw)
      switch (expr.type) {
        case "StringLiteral":
        case "NumericLiteral":
        case "BooleanLiteral":
        case "NullLiteral":
        case "BigIntLiteral":
        case "RegExpLiteral":
          return "primitive"
        case "TemplateLiteral":
          for (const e of expr.expressions) checkExpr(e)
          return "primitive"
        case "Identifier": {
          if (paramNames.has(expr.name) || localConsts.has(expr.name)) return "unknown"
          if (!outerScope.has(expr.name) && GLOBAL_CONSTANTS.has(expr.name)) return "primitive"
          const f = this.lookup(outerScope, expr.name)
          if (f && !f.written && !f.mutatedProps) {
            if (f.solidColor) return "solidColor"
            if (f.constKind === "primitive") return "primitive"
            if (f.constKind === "plainObject" || f.constKind === "plainArray" || f.plainData) return "plainData"
          }
          impure = true
          return "unknown"
        }
        case "UnaryExpression":
          if (expr.operator === "delete") { impure = true; return "unknown" }
          checkExpr(expr.argument)
          return "primitive"
        case "BinaryExpression":
          checkExpr(expr.left)
          checkExpr(expr.right)
          return "primitive"
        case "LogicalExpression": {
          const l = checkExpr(expr.left)
          const r = checkExpr(expr.right)
          return l === r ? l : (l === "plainData" || l === "primitive") && (r === "plainData" || r === "primitive") ? "plainData" : "unknown"
        }
        case "ConditionalExpression": {
          checkExpr(expr.test)
          const c = checkExpr(expr.consequent)
          const a = checkExpr(expr.alternate)
          return c === a ? c : (c === "plainData" || c === "primitive") && (a === "plainData" || a === "primitive") ? "plainData" : "unknown"
        }
        case "MemberExpression":
        case "OptionalMemberExpression": {
          if (expr.computed) checkExpr(expr.property)
          const obj = unwrapExpression(expr.object)
          if (obj.type === "Identifier") {
            if (paramNames.has(obj.name)) {
              readsParamProp = true
              return "unknown"
            }
            if (!outerScope.has(obj.name) && obj.name === "Math" && !expr.computed) return "primitive"
            if (localConsts.has(obj.name)) {
              // Local var could hold anything derived from params; conservatively mark param prop read.
              readsParamProp = true
              return "unknown"
            }
            const f = this.lookup(outerScope, obj.name)
            if (f && !f.written && !f.mutatedProps && (f.constKind === "plainObject" || f.constKind === "plainArray" || f.plainData)) {
              return "plainData"
            }
            impure = true
            return "unknown"
          }
          const objKind = checkExpr(obj)
          if (objKind === "plainData" || objKind === "primitive") return "plainData"
          impure = true
          return "unknown"
        }
        case "ObjectExpression":
          for (const p of expr.properties) {
            if (p.type !== "ObjectProperty") { impure = true; return "unknown" }
            if (p.computed) checkExpr(p.key)
            checkExpr(p.value)
          }
          return "plainData"
        case "ArrayExpression":
          for (const el of expr.elements) {
            if (el === null) continue
            if (el.type === "SpreadElement") { impure = true; return "unknown" }
            checkExpr(el)
          }
          return "plainData"
        case "CallExpression": {
          for (const arg of expr.arguments) {
            if (arg.type === "SpreadElement") { impure = true; return "unknown" }
            checkExpr(arg)
          }
          if (impure) return "unknown"
          const callee = unwrapExpression(expr.callee)
          if (callee.type === "Identifier") {
            if (!outerScope.has(callee.name) && PURE_GLOBAL_FUNCTIONS.has(callee.name)) return "primitive"
            const f = this.lookup(outerScope, callee.name)
            if (f && !f.written && f.fnPurity === "pureScalar") return f.fnReturn ?? "unknown"
            impure = true
            return "unknown"
          }
          if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
            const prop = callee.property.name
            const obj = unwrapExpression(callee.object)
            if (obj.type === "Identifier" && !outerScope.has(obj.name)) {
              if (obj.name === "Math" && PURE_MATH_METHODS.has(prop)) return "primitive"
              if (obj.name === "Number" && PURE_NUMBER_METHODS.has(prop)) return "primitive"
              if (obj.name === "Array" && prop === "isArray") return "primitive"
            }
            if (obj.type === "Identifier" && this.runtimeNamespaces.has(obj.name) && !outerScope.isShadowed(obj.name) && KNOWN_PURE_RUNTIME_EXPORTS.has(prop)) {
              return SOLID_COLOR_PURE_EXPORTS.has(prop) ? "solidColor" : "primitive"
            }
            if (PURE_PRIMITIVE_METHODS.has(prop)) {
              const recv = checkExpr(obj)
              if (recv === "primitive" || recv === "plainData" || (obj.type === "Identifier" && paramNames.has(obj.name))) {
                if (obj.type === "Identifier" && paramNames.has(obj.name)) readsParamProp = true
                return "primitive"
              }
            }
          }
          impure = true
          return "unknown"
        }
        default:
          impure = true
          return "unknown"
      }
    }

    const checkStmt = (stmt: t.Statement): void => {
      if (impure) return
      switch (stmt.type) {
        case "ReturnStatement":
          returnKinds.push(stmt.argument ? checkExpr(stmt.argument) : "primitive")
          return
        case "VariableDeclaration":
          if (stmt.kind !== "const") { impure = true; return }
          for (const d of stmt.declarations) {
            if (d.id.type !== "Identifier" || !d.init) { impure = true; return }
            checkExpr(d.init)
            localConsts.add(d.id.name)
          }
          return
        case "IfStatement":
          checkExpr(stmt.test)
          checkStmt(stmt.consequent)
          if (stmt.alternate) checkStmt(stmt.alternate)
          return
        case "BlockStatement":
          for (const s of stmt.body) checkStmt(s)
          return
        case "SwitchStatement":
          checkExpr(stmt.discriminant)
          for (const c of stmt.cases) {
            if (c.test) checkExpr(c.test)
            for (const s of c.consequent) checkStmt(s)
          }
          return
        case "BreakStatement":
        case "EmptyStatement":
          return
        default:
          impure = true
      }
    }

    if (fn.body.type === "BlockStatement") {
      for (const s of fn.body.body) checkStmt(s)
    } else {
      returnKinds.push(checkExpr(fn.body))
    }

    if (impure) return { purity: "impure", returnKind: "unknown" }

    let unifiedReturn: FnReturnKind = "primitive"
    if (returnKinds.length > 0) {
      unifiedReturn = returnKinds[0]
      for (let i = 1; i < returnKinds.length; i++) {
        if (returnKinds[i] !== unifiedReturn) {
          unifiedReturn = (unifiedReturn === "primitive" || unifiedReturn === "plainData" || unifiedReturn === "solidColor") &&
            (returnKinds[i] === "primitive" || returnKinds[i] === "plainData" || returnKinds[i] === "solidColor")
            ? "plainData" : "unknown"
        }
      }
    }
    return {
      purity: readsParamProp ? "pureReadOnly" : "pureScalar",
      returnKind: unifiedReturn,
    }
  }

  /** Scope recorded for a JSX element or expression container during the walk. */
  scopeOf(node: t.Node): LexicalScope | undefined {
    return this.nodeScopes.get(node)
  }

  /**
   * Determine whether `node` may read reactive signals, memos, or getter props under `scope`.
   */
  isDynamic(node: t.Node, scope: LexicalScope | undefined, lazyJsx = false): boolean {
    const dynamic = (child: t.Node) => this.isDynamic(child, scope, lazyJsx)
    switch (node.type) {
      case "Identifier":
      case "StringLiteral":
      case "NumericLiteral":
      case "BooleanLiteral":
      case "NullLiteral":
      case "BigIntLiteral":
      case "RegExpLiteral":
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        return false
      case "ClassExpression":
        return Boolean(node.superClass && dynamic(node.superClass)) || node.body.body.some(member =>
          ("computed" in member && member.computed && dynamic(member.key)) || member.type === "StaticBlock" ||
          ("static" in member && member.static && "value" in member && member.value && dynamic(member.value)))
      case "JSXElement":
      case "JSXFragment":
        return lazyJsx
      case "CallExpression":
        if (this.opaque || !scope) return true
        return !this.classifyPureCall(node, scope)
      case "MemberExpression":
      case "OptionalMemberExpression":
        if (this.opaque || !scope) return true
        return !this.isNonDynamicMember(node, scope)
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
      case "TSTypeAssertion":
      case "ParenthesizedExpression":
        return dynamic(node.expression)
      case "UnaryExpression":
        return dynamic(node.argument)
      case "BinaryExpression":
      case "LogicalExpression":
        return dynamic(node.left) || dynamic(node.right)
      case "ConditionalExpression":
        return dynamic(node.test) || dynamic(node.consequent) || dynamic(node.alternate)
      case "TemplateLiteral":
      case "SequenceExpression":
        return node.expressions.some(dynamic)
      case "ArrayExpression":
        return node.elements.some(el => el && dynamic(el.type === "SpreadElement" ? el.argument : el))
      case "ObjectExpression":
        return node.properties.some(prop => prop.type === "SpreadElement" ||
          (prop.computed && dynamic(prop.key)) ||
          (prop.type === "ObjectProperty" && dynamic(prop.value)) ||
          (prop.type === "ObjectMethod" && prop.kind !== "method"))
      case "NewExpression":
        return dynamic(node.callee) || node.arguments.some(dynamic)
      default:
        return true
    }
  }

  /**
   * If `node` is an identifier bound to a compile-time constant literal (`const x = 12`), return its
   * literal JS text so it can be folded directly into an eager module-level `_$template(...)`.
   */
  inlineConstantCode(node: t.Node, scope: LexicalScope | undefined): string | undefined {
    if (this.opaque || !scope) return undefined
    const expr = unwrapExpression(node)
    if (expr.type !== "Identifier") return undefined
    const fact = this.lookup(scope, expr.name)
    if (fact && !fact.written && fact.inlineLiteralCode !== undefined) return fact.inlineLiteralCode
    return undefined
  }

  /**
   * Classify whether `node` can be hoisted into a module-level `_$template(...)` or constant singleton:
   * - `"eager"`: pure literals, inlined literal `const`s, and imported pure runtime calls (zero TDZ, zero local capture).
   * - `"lazy"`: references immutable module-level `const` bindings / pure module functions (requires `let _$t; (_$t ??= ...)` to guarantee zero TDZ).
   * - `"none"`: references function-local non-literal variables or dynamic/impure expressions.
   */
  hoistTier(node: t.Node, scope: LexicalScope | undefined): TemplateHoistTier {
    if (this.opaque || !scope) return this.pureLiteralOnly(node) ? "eager" : "none"
    const expr = unwrapExpression(node)
    // Reject TS type assertions on eager path when nested inside non-program scopes (could reference a local `type` alias).
    const hasTsCast = expr !== node && !scope.isProgram

    let tier: TemplateHoistTier = "eager"
    const join = (next: TemplateHoistTier): boolean => {
      if (next === "none") { tier = "none"; return false }
      if (next === "lazy") tier = "lazy"
      return true
    }

    switch (expr.type) {
      case "StringLiteral":
      case "NumericLiteral":
      case "BooleanLiteral":
      case "NullLiteral":
        return hasTsCast ? "lazy" : "eager"
      case "TemplateLiteral":
        for (const e of expr.expressions) {
          if (!join(this.hoistTier(e, scope))) return "none"
        }
        return hasTsCast && tier === "eager" ? "lazy" : tier
      case "UnaryExpression":
        if (expr.operator === "-" || expr.operator === "+" || expr.operator === "!" || expr.operator === "void") {
          if (!join(this.hoistTier(expr.argument, scope))) return "none"
          return hasTsCast && tier === "eager" ? "lazy" : tier
        }
        return "none"
      case "BinaryExpression":
      case "LogicalExpression":
        if (!join(this.hoistTier(expr.left, scope)) || !join(this.hoistTier(expr.right, scope))) return "none"
        return hasTsCast && tier === "eager" ? "lazy" : tier
      case "ConditionalExpression":
        if (!join(this.hoistTier(expr.test, scope)) ||
            !join(this.hoistTier(expr.consequent, scope)) ||
            !join(this.hoistTier(expr.alternate, scope))) return "none"
        return hasTsCast && tier === "eager" ? "lazy" : tier
      case "Identifier": {
        if (!scope.has(expr.name) && GLOBAL_CONSTANTS.has(expr.name)) return hasTsCast ? "lazy" : "eager"
        const fact = this.lookup(scope, expr.name)
        if (!fact || fact.written || fact.mutatedProps) return "none"
        // Inlineable primitive literal (even from module scope!) only needs "lazy" if emitted by name,
        // or "eager" when caller substitutes `inlineConstantCode`. Here check module-scope reachability:
        if (!fact.isProgram) return "none"
        if (fact.pureRuntimeImport) return hasTsCast ? "lazy" : "eager"
        if (fact.constKind && fact.constKind !== "unknown") return "lazy"
        return "none"
      }
      case "MemberExpression":
      case "OptionalMemberExpression": {
        if (!this.isPlainDataMember(expr, scope)) return "none"
        if (expr.computed && !join(this.hoistTier(expr.property, scope))) return "none"
        const obj = unwrapExpression(expr.object)
        if (obj.type === "Identifier" && !scope.has(obj.name) && obj.name === "Math" && !expr.computed) {
          return hasTsCast ? "lazy" : "eager"
        }
        if (!join(this.hoistTier(obj, scope))) return "none"
        return tier === "eager" && hasTsCast ? "lazy" : tier
      }
      case "CallExpression": {
        const callInfo = this.classifyPureCall(expr, scope)
        if (!callInfo) return "none"
        for (const arg of expr.arguments) {
          if (arg.type === "SpreadElement" || !join(this.hoistTier(arg, scope))) return "none"
        }
        const callee = unwrapExpression(expr.callee)
        if (callee.type === "Identifier") {
          if (!scope.has(callee.name) && PURE_GLOBAL_FUNCTIONS.has(callee.name)) {
            return hasTsCast && tier === "eager" ? "lazy" : tier
          }
          const fact = this.lookup(scope, callee.name)
          if (!fact || !fact.isProgram) return "none"
          // Imported pure helpers (`rawColor("#...")`) are initialized right after imports -> safe in eager templates!
          if (fact.pureRuntimeImport) return hasTsCast && tier === "eager" ? "lazy" : tier
          // User-defined module functions (`font(14)`) might reference module `const`s -> lazy template!
          return "lazy"
        }
        if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
          const obj = unwrapExpression(callee.object)
          if (obj.type === "Identifier" && !scope.has(obj.name) && (obj.name === "Math" || obj.name === "Number" || obj.name === "Array")) {
            return hasTsCast && tier === "eager" ? "lazy" : tier
          }
          if (obj.type === "Identifier" && this.runtimeNamespaces.has(obj.name) && !scope.isShadowed(obj.name)) {
            return hasTsCast && tier === "eager" ? "lazy" : tier
          }
          if (!join(this.hoistTier(obj, scope))) return "none"
          return hasTsCast && tier === "eager" ? "lazy" : tier
        }
        return "none"
      }
      case "ArrayExpression":
        for (const el of expr.elements) {
          if (el === null || el.type === "SpreadElement") return "none"
          if (!join(this.hoistTier(el, scope))) return "none"
        }
        return hasTsCast && tier === "eager" ? "lazy" : tier
      case "ObjectExpression":
        for (const p of expr.properties) {
          if (p.type !== "ObjectProperty" || p.computed) return "none"
          if (p.key.type !== "Identifier" && p.key.type !== "StringLiteral" && p.key.type !== "NumericLiteral") return "none"
          if (!join(this.hoistTier(p.value, scope))) return "none"
        }
        return hasTsCast && tier === "eager" ? "lazy" : tier
      default:
        return "none"
    }
  }

  private pureLiteralOnly(node: t.Node): boolean {
    switch (node.type) {
      case "StringLiteral":
      case "NumericLiteral":
      case "BooleanLiteral":
      case "NullLiteral":
        return true
      case "TemplateLiteral":
        return node.expressions.length === 0
      case "ParenthesizedExpression":
        return this.pureLiteralOnly(node.expression)
      case "UnaryExpression":
        return (node.operator === "-" || node.operator === "+" || node.operator === "!") && this.pureLiteralOnly(node.argument)
      case "ArrayExpression":
        return node.elements.every(el => el !== null && el.type !== "SpreadElement" && this.pureLiteralOnly(el))
      case "ObjectExpression":
        return node.properties.every(p =>
          p.type === "ObjectProperty" && !p.computed && !p.shorthand &&
          (p.key.type === "Identifier" || p.key.type === "StringLiteral" || p.key.type === "NumericLiteral") &&
          this.pureLiteralOnly(p.value))
      default:
        return false
    }
  }

  private scopeId(scope: LexicalScope | undefined): number {
    if (!scope) return 0
    let id = this.scopeIds.get(scope)
    if (id === undefined) {
      id = this.nextScopeId++
      this.scopeIds.set(scope, id)
    }
    return id
  }

  /**
   * Compute a canonical single-source reactive signature for a dynamic expression so multiple bindings
   * driven by the exact same reactive source (e.g. `props.order.*` or `size()`) can coalesce into one
   * `_$bindEffect` without ever over-coalescing disjoint signals (Invariant I-C3).
   *
   * Returns `undefined` when the expression reads 0 sources, >= 2 distinct sources, or any unanalyzable
   * call/spread/getter that could hide additional reactive reads.
   */
  reactiveSourceSignature(node: t.Node, scope: LexicalScope | undefined): string | undefined {
    if (this.opaque || !scope) return undefined
    let sourceKey: string | undefined
    let aborted = false

    const addSource = (key: string): void => {
      if (aborted) return
      if (sourceKey === undefined) sourceKey = key
      else if (sourceKey !== key) aborted = true
    }

    const staticPropKey = (prop: t.Node, computed: boolean): string | undefined => {
      if (!computed && prop.type === "Identifier") return prop.name
      if (computed) {
        const u = unwrapExpression(prop)
        if (u.type === "StringLiteral") return u.value
        if (u.type === "NumericLiteral") return String(u.value)
      }
      return undefined
    }

    const visit = (raw: t.Node): void => {
      if (aborted) return
      const expr = unwrapExpression(raw)
      if (!this.isDynamic(expr, scope, false)) return

      switch (expr.type) {
        case "Identifier":
        case "StringLiteral":
        case "NumericLiteral":
        case "BooleanLiteral":
        case "NullLiteral":
        case "BigIntLiteral":
        case "RegExpLiteral":
        case "ArrowFunctionExpression":
        case "FunctionExpression":
          return
        case "UnaryExpression":
          visit(expr.argument)
          return
        case "BinaryExpression":
        case "LogicalExpression":
          visit(expr.left)
          visit(expr.right)
          return
        case "ConditionalExpression":
          visit(expr.test)
          visit(expr.consequent)
          visit(expr.alternate)
          return
        case "TemplateLiteral":
        case "SequenceExpression":
          for (const e of expr.expressions) visit(e)
          return
        case "ArrayExpression":
          for (const el of expr.elements) {
            if (!el) continue
            if (el.type === "SpreadElement") { aborted = true; return }
            visit(el)
          }
          return
        case "ObjectExpression":
          for (const p of expr.properties) {
            if (p.type !== "ObjectProperty") { aborted = true; return }
            if (p.computed) visit(p.key)
            visit(p.value)
          }
          return
        case "MemberExpression":
        case "OptionalMemberExpression": {
          // Walk down the member chain to find the root dynamic object.
          const chain: (t.MemberExpression | t.OptionalMemberExpression)[] = []
          let cur: t.Node = expr
          while (cur.type === "MemberExpression" || cur.type === "OptionalMemberExpression") {
            chain.push(cur)
            cur = unwrapExpression(cur.object)
          }
          // Check computed property keys along the chain.
          for (let i = 0; i < chain.length; i++) {
            const link = chain[i]
            if (link.computed) visit(link.property)
          }
          if (aborted) return
          if (cur.type === "Identifier") {
            if (this.isPlainDataExpr(cur, scope)) return
            const firstLink = chain[chain.length - 1]
            const firstKey = staticPropKey(firstLink.property, firstLink.computed)
            if (firstKey === undefined) { aborted = true; return }
            const owner = bindingOwnerScope(scope, cur.name)
            addSource(`member:${this.scopeId(owner)}:${cur.name}.${firstKey}`)
            return
          }
          // Root is an expression (e.g. `item().title`, `STATUS[props.order.status].label`).
          visit(cur)
          return
        }
        case "CallExpression": {
          const callee = unwrapExpression(expr.callee)
          const hasSpread = expr.arguments.some(a => a.type === "SpreadElement")
          if (hasSpread) { aborted = true; return }

          // 1. Transparent pure wrapper calls (`rawColor(sig())`, `String(props.order.id)`, `Math.max(0, w())`, module pureScalar)
          if (callee.type === "Identifier") {
            if (!scope.has(callee.name) && PURE_TRANSPARENT_WRAPPERS.has(callee.name)) {
              for (const arg of expr.arguments) visit(arg)
              return
            }
            const fact = this.lookup(scope, callee.name)
            if (fact && !fact.written && fact.fnPurity === "pureScalar") {
              for (const arg of expr.arguments) visit(arg)
              return
            }
            // Zero-arg signal/memo accessor call `sig()`
            if (expr.arguments.length === 0) {
              const owner = bindingOwnerScope(scope, callee.name)
              addSource(`call:${this.scopeId(owner)}:${callee.name}`)
              return
            }
            aborted = true
            return
          }

          if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
            const prop = callee.property.name
            const obj = unwrapExpression(callee.object)
            // Pure static helpers (`Math.max(...)`, `UI.rawColor(...)`)
            if (obj.type === "Identifier" && !scope.has(obj.name) &&
                ((obj.name === "Math" && PURE_MATH_METHODS.has(prop)) ||
                 (obj.name === "Number" && PURE_NUMBER_METHODS.has(prop)) ||
                 (obj.name === "Array" && prop === "isArray"))) {
              for (const arg of expr.arguments) visit(arg)
              return
            }
            if (obj.type === "Identifier" && this.runtimeNamespaces.has(obj.name) &&
                !scope.isShadowed(obj.name) && KNOWN_PURE_RUNTIME_EXPORTS.has(prop)) {
              for (const arg of expr.arguments) visit(arg)
              return
            }
            // Pure primitive/array method on a dynamic value (`props.order.name.toUpperCase()`, `val().toFixed(2)`)
            if (PURE_PRIMITIVE_METHODS.has(prop) || PURE_ARRAY_METHODS.has(prop)) {
              visit(obj)
              for (const arg of expr.arguments) visit(arg)
              return
            }
            // Zero-arg method/accessor call on an identifier (`props.value()`, `item.count()`)
            if (expr.arguments.length === 0 && obj.type === "Identifier") {
              const owner = bindingOwnerScope(scope, obj.name)
              addSource(`mcall:${this.scopeId(owner)}:${obj.name}.${prop}`)
              return
            }
          }
          aborted = true
          return
        }
        default:
          aborted = true
      }
    }

    visit(node)
    return aborted ? undefined : sourceKey
  }

  /** True when `node` evaluates to a static solid color scalar (no gradient/shader, keeps `CAP_NONE`). */
  isStaticSolidColor(node: t.Node, scope: LexicalScope | undefined): boolean {
    const expr = unwrapExpression(node)
    if (expr.type === "StringLiteral" || (expr.type === "TemplateLiteral" && expr.expressions.length === 0)) return true
    if (this.opaque || !scope) return false
    if (expr.type === "Identifier") {
      const f = this.lookup(scope, expr.name)
      return Boolean(f && !f.written && !f.mutatedProps && f.solidColor)
    }
    if (expr.type === "CallExpression") {
      const info = this.classifyPureCall(expr, scope)
      return info?.returnKind === "solidColor"
    }
    if (expr.type === "MemberExpression" || expr.type === "OptionalMemberExpression") {
      return this.isStaticSolidColorMember(expr, scope)
    }
    return false
  }

  /** True when `name` resolves to a non-reassigned intra-module function declared with 0 parameters (`function Foo()`). */
  isZeroParamFunction(name: string, scope: LexicalScope | undefined): boolean {
    if (this.opaque || !scope) return false
    const fact = this.lookup(scope, name)
    return Boolean(fact && !fact.written && fact.fnNode && fact.fnNode.params.length === 0)
  }

  /** True when `node` evaluates to a static finite numeric scalar (keeps `CAP_NONE` for `radius`). */
  isStaticNumeric(node: t.Node, scope: LexicalScope | undefined): boolean {
    const expr = unwrapExpression(node)
    if (expr.type === "NumericLiteral" ||
        (expr.type === "UnaryExpression" && (expr.operator === "-" || expr.operator === "+") && expr.argument.type === "NumericLiteral")) {
      return true
    }
    if (this.opaque || !scope) return false
    if (expr.type === "Identifier") {
      const f = this.lookup(scope, expr.name)
      return Boolean(f && !f.written && !f.mutatedProps && f.numericScalar)
    }
    if (expr.type === "MemberExpression" || expr.type === "OptionalMemberExpression") {
      return this.isStaticNumericMember(expr, scope)
    }
    return false
  }
}
