import type * as t from "@babel/types"
import { collectPatternNames, unwrapExpression, type LexicalScope } from "@sunglint/tailwind/internal/ast-walk"

type Binding = "signal" | "inert" | "stable" | "written"
type Comparison = { node: t.BinaryExpression; source: string; key: t.Node }

function bindingScope(scope: LexicalScope, name: string): LexicalScope {
  while (!scope.bindings.has(name) && scope.parent) scope = scope.parent
  return scope
}

function literal(node: t.Node): boolean {
  return node.type === "StringLiteral" || node.type === "NumericLiteral" || node.type === "BooleanLiteral" ||
    node.type === "NullLiteral" || node.type === "BigIntLiteral" ||
    (node.type === "UnaryExpression" && node.operator === "-" &&
      (node.argument.type === "NumericLiteral" || node.argument.type === "BigIntLiteral"))
}

/** Facts are scoped to declarations, including parameters captured by nested JSX.
 * Finish the entire walk before using them: a later write can invalidate an earlier read. */
export class KeyedReads {
  readonly factories = new Set<string>()
  readonly merges = new Set<string>()
  readonly variantReaders = new Set<string>()
  readonly pureConstructors = new Set<string>()
  private readonly bindings = new Map<LexicalScope, Map<string, Binding>>()
  private readonly scopes = new Map<t.Node, LexicalScope>()
  private opaque = false

  private readonly source: string
  private readonly namespaces: ReadonlySet<string>

  constructor(source: string, namespaces: ReadonlySet<string>) {
    this.source = source
    this.namespaces = namespaces
  }

  private record(scope: LexicalScope, name: string, kind: Binding): void {
    const owner = bindingScope(scope, name)
    let entries = this.bindings.get(owner)
    if (!entries) this.bindings.set(owner, entries = new Map())
    if (entries.get(name) !== "written") entries.set(name, kind)
  }

  private factory(node: t.CallExpression, scope: LexicalScope): boolean {
    if (node.arguments.length > 1 || (node.arguments.length === 1 && node.arguments[0].type === "SpreadElement")) return false
    const callee = unwrapExpression(node.callee)
    if (callee.type === "Identifier") return this.factories.has(callee.name) && !scope.isShadowed(callee.name)
    return callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" &&
      callee.property.name === "createSignal" && callee.object.type === "Identifier" &&
      this.namespaces.has(callee.object.name) && !scope.isShadowed(callee.object.name)
  }

  enter(node: t.Node, scope: LexicalScope): void {
    if (node.type === "BinaryExpression" && (node.operator === "===" || node.operator === "!==")) this.scopes.set(node, scope)
    if (node.type === "JSXElement" || node.type === "JSXExpressionContainer") this.scopes.set(node, scope)
    if (node.type === "CallExpression" && node.callee.type === "Identifier") {
      const name = node.callee.name
      if ((this.merges.has(name) || this.variantReaders.has(name) || this.pureConstructors.has(name)) && !scope.isShadowed(name)) {
        this.scopes.set(node, scope)
      }
    }
    if (node.type === "Identifier" && (node.name === "eval" || node.name === "_$selectKey")) this.opaque = true
    if (node.type === "VariableDeclaration" && node.kind === "const" && !node.declare) {
      for (const { id, init } of node.declarations) {
        if (id.type === "Identifier") {
          const rhs = init ? unwrapExpression(init) : undefined
          const inert = rhs !== undefined && (literal(rhs) || rhs.type === "ArrowFunctionExpression" || rhs.type === "FunctionExpression")
          this.record(scope, id.name, inert ? "inert" : "stable")
        }
        if (id.type === "ArrayPattern" && id.elements[0]?.type === "Identifier" &&
            init?.type === "CallExpression" && this.factory(init, scope)) this.record(scope, id.elements[0].name, "signal")
      }
    } else if (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression" || node.type === "FunctionDeclaration") {
      if (node.type === "FunctionDeclaration" && !node.declare && node.id && scope.parent) {
        this.record(scope.parent, node.id.name, "inert")
      }
      for (const param of node.params) if (param.type === "Identifier") this.record(scope, param.name, "stable")
    } else if (node.type === "AssignmentExpression" || node.type === "UpdateExpression" ||
               node.type === "ForOfStatement" || node.type === "ForInStatement") {
      const names = new Set<string>()
      collectPatternNames(node.type === "UpdateExpression" ? node.argument : node.left, names)
      for (const name of names) this.record(scope, name, "written")
    }
  }

  private lookup(scope: LexicalScope, name: string): Binding | undefined {
    return this.bindings.get(bindingScope(scope, name))?.get(name)
  }

  private isInertValue(input: t.Node, scope: LexicalScope | undefined): boolean {
    const expr = unwrapExpression(input)
    if (literal(expr) || expr.type === "ArrowFunctionExpression" || expr.type === "FunctionExpression") return true
    if (expr.type === "Identifier") {
      if (!scope) return false
      return this.lookup(scope, expr.name) === "inert" ||
        (!scope.has(expr.name) && ["undefined", "NaN", "Infinity"].includes(expr.name))
    }
    if (expr.type === "ObjectExpression") {
      return expr.properties.every(p => p.type === "ObjectProperty" && !p.computed && this.isInertValue(p.value, scope))
    }
    if (expr.type === "ArrayExpression") {
      return expr.elements.every(el => el !== null && el.type !== "SpreadElement" && this.isInertValue(el, scope))
    }
    if (expr.type === "UnaryExpression" && expr.operator === "void") {
      return this.isInertValue(expr.argument, scope)
    }
    if (expr.type === "CallExpression" && expr.callee.type === "Identifier" &&
        this.pureConstructors.has(expr.callee.name) && this.scopes.has(expr)) {
      return expr.arguments.every(arg => arg.type !== "SpreadElement" && this.isInertValue(arg, scope))
    }
    return false
  }

  private isVariantSwitch(input: t.Node, pure: (node: t.Node) => boolean): boolean {
    let expr = unwrapExpression(input)
    // Dual-channel Tailwind tokens wrap variant switches in a zero-arg thunk `box: () => (() => { switch (...) })()`.
    if (expr.type === "ArrowFunctionExpression" && expr.params.length === 0 && !expr.async && expr.body.type !== "BlockStatement") {
      expr = unwrapExpression(expr.body)
    }
    if (expr.type !== "CallExpression" || expr.arguments.length !== 0) return false
    const callee = unwrapExpression(expr.callee)
    if (callee.type !== "ArrowFunctionExpression" || callee.params.length !== 0 || callee.async ||
        callee.body.type !== "BlockStatement" || callee.body.body.length !== 1) return false
    const stmt = callee.body.body[0]
    if (stmt.type !== "SwitchStatement") return false
    const disc = unwrapExpression(stmt.discriminant)
    if (disc.type !== "CallExpression" || disc.callee.type !== "Identifier" ||
        !this.variantReaders.has(disc.callee.name) || !this.scopes.has(disc) || disc.arguments.length !== 2) return false
    const [widths, dark] = disc.arguments
    if (widths.type !== "ArrayExpression" || !widths.elements.every(el => el !== null && literal(el))) return false
    if (dark.type !== "BooleanLiteral") return false
    return stmt.cases.every(c =>
      (c.test == null || literal(c.test)) &&
      c.consequent.length === 1 &&
      c.consequent[0].type === "ReturnStatement" &&
      c.consequent[0].argument != null &&
      pure(c.consequent[0].argument),
    )
  }

  private comparison(node: t.BinaryExpression): Comparison | undefined {
    const scope = this.scopes.get(node)
    if (!scope) return
    const binding = (name: string) => this.lookup(scope, name)
    const signal = (expr: t.Node) => expr.type === "CallExpression" && expr.arguments.length === 0 &&
      expr.callee.type === "Identifier" && binding(expr.callee.name) === "signal" ? expr.callee.name : undefined
    const left = unwrapExpression(node.left), right = unwrapExpression(node.right)
    const lhs = signal(left)
    const source = lhs ?? signal(right)
    const key = lhs ? right : left
    if (!source) return
    const keyBinding = key.type === "Identifier" ? binding(key.name) : undefined
    if (literal(key) || signal(key) || (key.type === "Identifier" && (keyBinding === "stable" || keyBinding === "inert" ||
        (!scope.has(key.name) && ["undefined", "NaN", "Infinity"].includes(key.name))))) return { node, source, key }
  }

  /** All retained segments share one host effect. A static reference can still
   * contain getters, so allow only literals, fresh data objects, and inert callbacks beside a spread. */
  isolatedSpread(node: t.JSXElement, skip: ReadonlySet<string>): t.JSXSpreadAttribute | undefined {
    const scope = this.scopes.get(node)
    let spread: t.JSXSpreadAttribute | undefined
    for (const attr of node.openingElement.attributes) {
      if (attr.type === "JSXSpreadAttribute") {
        if (spread) return
        spread = attr
      } else if (attr.name.type === "JSXIdentifier" && !skip.has(attr.name.name) && attr.value) {
        if (attr.value.type === "StringLiteral") continue
        if (attr.value.type !== "JSXExpressionContainer") return
        if (!this.isInertValue(attr.value.expression, scope)) return
      }
    }
    return spread
  }

  /** A subscription covers a whole host binding. Narrowing one read must never
   * suppress a sibling getter, side effect, opaque spread, or component callback. */
  rewrite(root: t.Node, helper: () => string, spread = false, scopeNode?: t.Node): string | undefined {
    if (this.opaque) return
    const rootScope = this.scopes.get(root) ?? (scopeNode ? this.scopes.get(scopeNode) : undefined)
    const matches: Comparison[] = []
    const pure = (input: t.Node): boolean => {
      const node = unwrapExpression(input)
      switch (node.type) {
        case "BinaryExpression": {
          const match = this.comparison(node)
          if (!match) return false
          matches.push(match)
          return true
        }
        case "ConditionalExpression": return pure(node.test) && pure(node.consequent) && pure(node.alternate)
        case "UnaryExpression":
          if (node.operator === "!") return pure(node.argument)
          if (node.operator === "void") return pure(node.argument)
          return literal(node)
        case "LogicalExpression": return pure(node.left) && pure(node.right)
        case "ObjectExpression": return spread && node.properties.every(p =>
          p.type === "ObjectProperty" && !p.computed && pure(p.value))
        case "ArrayExpression": return spread && node.elements.every(el => el !== null && pure(el))
        case "ArrowFunctionExpression":
          return spread && this.isVariantSwitch(node, pure)
        case "CallExpression":
          return spread && (
            this.isVariantSwitch(node, pure) ||
            (node.callee.type === "Identifier" && this.pureConstructors.has(node.callee.name) && this.scopes.has(node) &&
              node.arguments.every(arg => arg.type !== "SpreadElement" && pure(arg)))
          )
        case "Identifier":
          return rootScope !== undefined && (
            this.lookup(rootScope, node.name) === "inert" ||
            (!rootScope.has(node.name) && ["undefined", "NaN", "Infinity"].includes(node.name))
          )
        default: return literal(node)
      }
    }

    // The stock Tailwind transform emits a non-lazy merge of data-only patches.
    // Its third argument denotes opaque spreads, which must keep their original reads.
    if (spread) {
      if (root.type !== "CallExpression" || root.callee.type !== "Identifier" || !this.merges.has(root.callee.name) ||
          !this.scopes.has(root) || root.arguments.length !== 2 ||
          root.arguments[0].type !== "ArrayExpression" || root.arguments[1].type !== "BooleanLiteral" || !pure(root.arguments[0])) return
    } else if (!pure(root)) return
    if (!matches.length) return
    const name = helper()
    let cursor = root.start!, code = ""
    for (const { node, source, key } of matches) {
      const value = this.source.slice(key.start!, key.end!)
      code += this.source.slice(cursor, node.start!) + (node.operator === "!==" ? "!" : "") + `${name}(${source}, ${value})`
      cursor = node.end!
    }
    return code + this.source.slice(cursor, root.end!)
  }
}
