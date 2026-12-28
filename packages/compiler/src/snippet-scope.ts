import type * as t from "@babel/types"
import type { LexicalScope } from "@sunglint/tailwind/internal/ast-walk"
import { isBannedKey } from "./snippet-guard.ts"

/** Every name confined code may use without declaring it. Anything else is refused, so a new platform global stays out. */
const allowedGlobals: ReadonlySet<string> = new Set([
  "undefined", "NaN", "Infinity", "arguments",
  "Object", "Array", "String", "Number", "Boolean", "BigInt", "Symbol", "Math", "JSON", "Date", "RegExp", "Intl",
  "Map", "Set", "WeakMap", "WeakSet", "Promise", "Iterator",
  "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "AggregateError",
  "ArrayBuffer", "DataView", "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array",
  "Int32Array", "Uint32Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
  "isNaN", "isFinite", "parseInt", "parseFloat", "structuredClone", "atob", "btoa",
  "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI", "URL", "URLSearchParams",
  "TextEncoder", "TextDecoder", "Blob", "console", "performance", "crypto",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask",
  "requestAnimationFrame", "cancelAnimationFrame",
])

/** Platform names worth naming in the message, because models reach for them. */
const platformGlobals: ReadonlySet<string> = new Set([
  "eval", "Function", "globalThis", "window", "self", "document", "global",
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Request", "Response", "BroadcastChannel", "MessageChannel",
  "Worker", "SharedWorker", "ServiceWorker", "importScripts", "postMessage", "alert", "confirm", "prompt", "open",
  "localStorage", "sessionStorage", "indexedDB", "caches", "cookieStore",
  "navigator", "location", "history", "opener", "parent", "top", "frames",
  "process", "Bun", "Deno", "require", "module", "exports", "Buffer", "Proxy", "Reflect", "Atomics", "SharedArrayBuffer",
  "WebAssembly", "FinalizationRegistry", "WeakRef",
])

/** Shadowed inside the snippet's function as a second line of defence behind the static check. */
export const shadowedGlobals: readonly string[] = [...platformGlobals].filter(name => name !== "eval")

/** Names the compiler writes into confined code. A snippet may not spell them. */
export const harness = {
  load: "__sunglint_import", loadDefault: "__sunglint_import_default", exports: "__sunglint_exports",
  guard: "__sunglint_guard", depth: "__sunglint_s", error: "__sunglint_e",
} as const
export const harnessNames: ReadonlySet<string> = new Set(Object.values(harness))

export type GlobalUse = "allowed" | "platform" | "harness" | "unknown"

export function classifyGlobal(name: string): GlobalUse {
  if (allowedGlobals.has(name)) return "allowed"
  if (harnessNames.has(name)) return "harness"
  return platformGlobals.has(name) ? "platform" : "unknown"
}

function isPatternParent(parent: t.Node, key: string | undefined): boolean {
  switch (parent.type) {
    case "VariableDeclarator":
    case "ClassDeclaration":
    case "ClassExpression":
      return key === "id"
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassMethod":
    case "ClassPrivateMethod":
    case "ObjectMethod":
      return key === "id" || key === "params"
    case "CatchClause":
      return key === "param"
    default:
      return false
  }
}

function isNonReferenceIdentifier(node: t.Identifier, parent: t.Node | undefined, key: string | undefined): boolean {
  if (!parent) return false
  if (isPatternParent(parent, key)) return true
  switch (parent.type) {
    case "MemberExpression":
    case "OptionalMemberExpression":
      return key === "property" && !parent.computed
    case "ObjectProperty":
    case "ObjectMethod":
    case "ClassMethod":
    case "ClassProperty":
      return key === "key" && !parent.computed
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return key === "label"
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "ExportSpecifier":
    case "MetaProperty":
    case "PrivateName":
      return true
    default:
      return false
  }
}

/** The name `node` reads from outside every scope, or undefined when it is declared or not a reference. */
export function freeReference(node: t.Node, scope: LexicalScope, parent: t.Node | undefined, key: string | undefined): string | undefined {
  if (node.type !== "Identifier" || scope.has(node.name) || isNonReferenceIdentifier(node, parent, key)) return undefined
  return node.name
}

function staticPropertyName(node: t.Node): string | undefined {
  if (node.type === "StringLiteral") return node.value
  if (node.type === "TemplateLiteral" && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw
  }
  return undefined
}

/** A computed key whose value is only known at run time. */
export function dynamicKey(node: t.Node): t.Node | undefined {
  const { computed, property } = node as t.MemberExpression
  if ((node.type !== "MemberExpression" && node.type !== "OptionalMemberExpression") || !computed) return undefined
  return property.type === "NumericLiteral" || staticPropertyName(property) !== undefined ? undefined : property
}

/** What strict mode refuses about one node on its own: escape hatches, not unknown names. */
export function forbiddenSyntax(node: t.Node): string | undefined {
  switch (node.type) {
    case "Import":
    case "ImportExpression":
      return "Dynamic import() is not allowed in strict sandbox mode."
    case "MetaProperty":
      return "Meta properties such as import.meta are not allowed in strict sandbox mode."
    case "WithStatement":
      return "with statements are not allowed in strict sandbox mode."
    case "MemberExpression":
    case "OptionalMemberExpression": {
      const { property } = node
      const name = !node.computed && property.type === "Identifier" ? property.name : node.computed ? staticPropertyName(property) : undefined
      return name !== undefined && isBannedKey(name) ? `Property access "${name}" is not allowed in strict sandbox mode.` : undefined
    }
    case "ObjectPattern":
      for (const prop of node.properties) {
        if (prop.type !== "ObjectProperty") continue
        const name = !prop.computed && prop.key.type === "Identifier" ? prop.key.name : staticPropertyName(prop.key)
        if (name !== undefined && isBannedKey(name)) return `Destructuring property "${name}" is not allowed in strict sandbox mode.`
      }
      return undefined
    default:
      return undefined
  }
}

/** The variable whose contents an assignment, update or `delete` changes: `a` in `a.b.c = 1`. */
export function writtenRoot(node: t.Node): t.Identifier | undefined {
  let target: t.Node
  if (node.type === "AssignmentExpression") target = node.left
  else if (node.type === "UpdateExpression" || (node.type === "UnaryExpression" && node.operator === "delete")) target = node.argument
  else return undefined
  let member = false
  for (;;) {
    switch (target.type) {
      case "MemberExpression":
      case "OptionalMemberExpression":
        member = true
        target = target.object
        break
      case "TSNonNullExpression":
      case "TSAsExpression":
      case "ParenthesizedExpression":
        target = target.expression
        break
      case "Identifier":
        return member ? target : undefined
      default:
        return undefined
    }
  }
}
