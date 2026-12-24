import type * as t from "@babel/types"

const SKIP_KEYS = new Set([
  "type", "start", "end", "loc", "extra", "leadingComments", "trailingComments", "innerComments", "comments", "tokens",
])

/** Check whether an unknown value looks like a Babel AST node. */
export function isAstNode(value: unknown): value is t.Node {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string"
}

/** Visit every direct AST child of `node` in property order. */
export function visitChildren(
  node: t.Node,
  visit: (child: t.Node, key: string, parent: t.Node) => void,
): void {
  const record = node as unknown as Record<string, unknown>
  for (const key in record) {
    if (SKIP_KEYS.has(key)) continue
    const value = record[key]
    if (!value) continue
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i]
        if (isAstNode(item)) visit(item, key, node)
      }
    } else if (isAstNode(value)) {
      visit(value, key, node)
    }
  }
}

type JsxChild = t.JSXElement["children"][number]
type ChildExpression = t.JSXExpressionContainer | t.JSXElement | t.JSXFragment

/** JSX keeps spaces within a line and folds indentation and line endings between words. */
function jsxText(value: string): string {
  const lines = value.split(/\r\n|[\r\n]/)
  const words: string[] = []
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/\t/g, " ")
    if (i > 0) line = line.replace(/^ +/, "")
    if (i + 1 < lines.length) line = line.replace(/ +$/, "")
    if (line) words.push(line)
  }
  return words.join(" ")
}

export function significantChildren(children: readonly JsxChild[]): ChildExpression[]
export function significantChildren(children: readonly JsxChild[], keepText: true): (ChildExpression | t.JSXText)[]
export function significantChildren(children: readonly JsxChild[], keepText = false): (ChildExpression | t.JSXText)[] {
  const result: (ChildExpression | t.JSXText)[] = []
  for (const child of children) {
    if (child.type === "JSXText") {
      const value = keepText && jsxText(child.value)
      if (value) result.push({ ...child, value })
    } else if (child.type !== "JSXSpreadChild" &&
      !(child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression")) result.push(child)
  }
  return result
}

export function unwrapExpression(node: t.Node): t.Node {
  while (node.type === "ParenthesizedExpression" || node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" || node.type === "TSTypeAssertion") node = node.expression
  return node
}

/** Extract all bound value identifier names from a JS/TS destructuring pattern. */
export function collectPatternNames(pattern: t.Node | null | undefined, out: Set<string>): void {
  if (!pattern) return
  pattern = unwrapExpression(pattern)
  switch (pattern.type) {
    case "Identifier":
      out.add(pattern.name)
      return
    case "AssignmentPattern":
      collectPatternNames(pattern.left, out)
      return
    case "RestElement":
      collectPatternNames(pattern.argument, out)
      return
    case "ArrayPattern":
      for (const el of pattern.elements) {
        if (el) collectPatternNames(el, out)
      }
      return
    case "ObjectPattern":
      for (const prop of pattern.properties) {
        if (prop.type === "RestElement") collectPatternNames(prop.argument, out)
        else if (prop.type === "ObjectProperty") collectPatternNames(prop.value, out)
      }
      return
    case "TSParameterProperty":
      collectPatternNames(pattern.parameter, out)
      return
  }
}

function isFunction(node: t.Node | undefined): boolean {
  return node?.type === "FunctionDeclaration" || node?.type === "FunctionExpression" || node?.type === "ArrowFunctionExpression" ||
    node?.type === "ClassMethod" || node?.type === "ClassPrivateMethod" || node?.type === "ObjectMethod"
}

/** Collect hoisted variables without crossing another function or static block. */
function collectHoistedVars(node: t.Node, out: Set<string>): void {
  if (node.type === "VariableDeclaration" && node.kind === "var") {
    for (const decl of node.declarations) collectPatternNames(decl.id, out)
    return
  }
  if (isFunction(node) || node.type === "StaticBlock" || node.type === "TSModuleBlock") return
  visitChildren(node, child => collectHoistedVars(child, out))
}

/** Collect direct lexical value bindings (`let`/`const`/`function`/`class`) declared in a statement list. */
function collectStatementBindings(statements: readonly t.Statement[], out: Set<string>, includeImports = false): void {
  for (const stmt of statements) {
    if (stmt.type === "VariableDeclaration") {
      if (stmt.declare) continue
      for (const decl of stmt.declarations) collectPatternNames(decl.id, out)
    } else if (stmt.type === "FunctionDeclaration") {
      if (!stmt.declare && stmt.id) out.add(stmt.id.name)
    } else if (stmt.type === "ClassDeclaration") {
      if (!stmt.declare && stmt.id) out.add(stmt.id.name)
    } else if (stmt.type === "TSEnumDeclaration" || stmt.type === "TSModuleDeclaration") {
      if (!stmt.declare && stmt.id.type === "Identifier") out.add(stmt.id.name)
    } else if (stmt.type === "TSImportEqualsDeclaration") {
      if (stmt.importKind !== "type") out.add(stmt.id.name)
    } else if (includeImports && stmt.type === "ImportDeclaration" && stmt.importKind !== "type") {
      for (const spec of stmt.specifiers) {
        if (spec.type === "ImportSpecifier" && spec.importKind === "type") continue
        out.add(spec.local.name)
      }
    } else if (stmt.type === "ExportNamedDeclaration" && stmt.exportKind !== "type" && stmt.declaration) {
      collectStatementBindings([stmt.declaration as t.Statement], out, false)
    } else if (stmt.type === "ExportDefaultDeclaration") {
      const d = stmt.declaration
      if ((d.type === "FunctionDeclaration" || d.type === "ClassDeclaration") && d.id) {
        out.add(d.id.name)
      }
    }
  }
}

export interface LexicalScope {
  readonly parent?: LexicalScope
  readonly isProgram: boolean
  readonly bindings: ReadonlySet<string>
  has(name: string): boolean
  /** True when a non-program scope binds `name` (shadowing a module-level import). */
  isShadowed(name: string): boolean
}

function makeScope(parent: LexicalScope | undefined, bindings: Set<string>, isProgram = false): LexicalScope {
  return {
    parent,
    isProgram,
    bindings,
    has(name: string): boolean {
      let cur: LexicalScope | undefined = this
      while (cur) {
        if (cur.bindings.has(name)) return true
        cur = cur.parent
      }
      return false
    },
    isShadowed(name: string): boolean {
      let cur: LexicalScope | undefined = this
      while (cur && !cur.isProgram) {
        if (cur.bindings.has(name)) return true
        cur = cur.parent
      }
      return false
    },
  }
}

export interface ScopedVisitor {
  enter?(node: t.Node, scope: LexicalScope, parent: t.Node | undefined, key: string | undefined): boolean | void
  exit?(node: t.Node, scope: LexicalScope, parent: t.Node | undefined, key: string | undefined): void
}

function childScopeFor(node: t.Node, parentScope: LexicalScope | undefined, parent: t.Node | undefined): LexicalScope | undefined {
  switch (node.type) {
    case "Program": {
      const bindings = new Set<string>()
      collectStatementBindings(node.body, bindings, true)
      for (const stmt of node.body) collectHoistedVars(stmt, bindings)
      return makeScope(parentScope, bindings, true)
    }
    case "BlockStatement":
    case "StaticBlock":
    case "TSModuleBlock": {
      const bindings = new Set<string>()
      collectStatementBindings(node.body, bindings)
      if (isFunction(parent) || node.type !== "BlockStatement") {
        for (const stmt of node.body) collectHoistedVars(stmt, bindings)
      }
      return makeScope(parentScope, bindings)
    }
    case "SwitchStatement": {
      const bindings = new Set<string>()
      for (const c of node.cases) collectStatementBindings(c.consequent, bindings)
      return makeScope(parentScope, bindings)
    }
    case "ForStatement": {
      if (node.init?.type === "VariableDeclaration" && node.init.kind !== "var") {
        const bindings = new Set<string>()
        for (const decl of node.init.declarations) collectPatternNames(decl.id, bindings)
        return makeScope(parentScope, bindings)
      }
      return undefined
    }
    case "ForInStatement":
    case "ForOfStatement": {
      if (node.left.type === "VariableDeclaration" && node.left.kind !== "var") {
        const bindings = new Set<string>()
        for (const decl of node.left.declarations) collectPatternNames(decl.id, bindings)
        return makeScope(parentScope, bindings)
      }
      return undefined
    }
    case "CatchClause": {
      const bindings = new Set<string>()
      if (node.param) collectPatternNames(node.param, bindings)
      return makeScope(parentScope, bindings)
    }
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ObjectMethod":
    case "ClassMethod":
    case "ClassPrivateMethod": {
      const bindings = new Set<string>()
      if (node.type === "FunctionExpression" && node.id) bindings.add(node.id.name)
      for (const param of node.params) collectPatternNames(param, bindings)
      return makeScope(parentScope, bindings)
    }
    case "ClassExpression": {
      if (!node.id) return undefined
      return makeScope(parentScope, new Set([node.id.name]))
    }
    default:
      return undefined
  }
}

/**
 * Walk a Babel AST while maintaining accurate JS/TS lexical value scopes (ignoring type-only bindings).
 * Returning `false` from `visitor.enter` skips descending into that node's children.
 */
export function walkScoped(root: t.File | t.Program, visitor: ScopedVisitor): void {
  const program = root.type === "File" ? root.program : root
  const emptyScope = makeScope(undefined, new Set(), true)

  function walk(node: t.Node, scope: LexicalScope, parent: t.Node | undefined, key: string | undefined): void {
    const nextScope = childScopeFor(node, scope, parent) ?? scope
    const descend = visitor.enter?.(node, nextScope, parent, key)
    if (descend !== false) {
      visitChildren(node, (child, childKey) => {
        const outer = (node.type === "SwitchStatement" && childKey === "discriminant") ||
          ((node.type === "ClassMethod" || node.type === "ClassPrivateMethod" || node.type === "ObjectMethod") &&
            (childKey === "key" || childKey === "decorators"))
        walk(child, outer ? scope : nextScope, node, childKey)
      })
    }
    visitor.exit?.(node, nextScope, parent, key)
  }

  walk(program, emptyScope, undefined, undefined)
}
