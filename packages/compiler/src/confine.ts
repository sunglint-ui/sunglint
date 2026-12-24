import { parse } from "@babel/parser"
import type * as t from "@babel/types"
import MagicString from "magic-string"
import { walkScoped } from "@sunglint/tailwind/internal/ast-walk"
import { classifyGlobal, dynamicKey, forbiddenSyntax, freeReference, harness } from "./snippet-scope.ts"

type FunctionNode = t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression | t.ObjectMethod | t.ClassMethod | t.ClassPrivateMethod
type LoopNode = t.ForStatement | t.ForInStatement | t.ForOfStatement | t.WhileStatement | t.DoWhileStatement

const { guard, depth, error } = harness
const open = `const ${depth} = ${guard}.enter(); try {`
const close = `} catch (${error}) { return ${guard}.fail(${error}, ${depth}) } finally { ${guard}.leave(${depth}) }`
const turn = ` ${guard}.tick();`

function functionOf(node: t.Node): FunctionNode | undefined {
  switch (node.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ObjectMethod":
    case "ClassMethod":
    case "ClassPrivateMethod":
      return node
    default:
      return undefined
  }
}

function loopOf(node: t.Node): LoopNode | undefined {
  switch (node.type) {
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement":
    case "WhileStatement":
    case "DoWhileStatement":
      return node
    default:
      return undefined
  }
}

/** Where statements may be inserted at the top of a block: after its directives. */
function bodyStart(body: t.BlockStatement): number {
  return body.directives.at(-1)?.end ?? body.start! + 1
}

/**
 * Check and instrument the exact JavaScript that is about to run. The check repeats what the source check reports with
 * better messages, because the text between them passed through two code generators.
 *
 * Wrapping text goes in with `appendLeft`: openings on the way down and closings on the way up, so that constructs
 * sharing an offset (`a => b => c`) nest in the right order.
 */
export function confine(code: string): { readonly code: string } | { readonly refused: string } {
  const ast = parse(code, { sourceType: "module", createParenthesizedExpressions: true })
  const magic = new MagicString(code)
  const guardedKeys = new Set<t.Node>()
  let refused: string | undefined

  function guardKey(node: t.Node): void {
    guardedKeys.add(node)
    magic.appendLeft(node.start!, `${guard}.key(`)
  }

  function openFunction(node: FunctionNode): void {
    const { body } = node
    if (node.generator) return
    if ("kind" in node && node.kind === "constructor") {
      magic.appendLeft(bodyStart(body as t.BlockStatement), turn)
      return
    }
    if (node.async) {
      const head = node.type === "ObjectMethod" || node.type === "ClassMethod" || node.type === "ClassPrivateMethod" ? node.key.start! : body.start!
      const at = node.start! + code.slice(node.start!, head).search(/\basync\b/)
      magic.remove(at, at + "async".length)
      const opening = ` return ${guard}.async(async () => {`
      if (body.type === "BlockStatement") magic.appendLeft(bodyStart(body), opening)
      else magic.appendLeft(body.start!, `{${opening} return (`)
      return
    }
    if (body.type === "BlockStatement") magic.appendLeft(bodyStart(body), ` ${open}`)
    else magic.appendLeft(body.start!, `{ ${open} return (`)
  }

  function closeFunction(node: FunctionNode): void {
    const { body } = node
    if (node.generator || ("kind" in node && node.kind === "constructor")) return
    const closing = node.async ? "})" : close
    if (body.type === "BlockStatement") magic.appendLeft(body.end! - 1, closing)
    else magic.appendLeft(body.end!, `) ${closing} }`)
  }

  walkScoped(ast, {
    enter(node, scope, parent, key) {
      refused ??= forbiddenSyntax(node)
      const name = freeReference(node, scope, parent, key)
      if (name !== undefined) {
        const use = classifyGlobal(name)
        if (use === "platform" || use === "unknown") refused ??= `Access to global "${name}" is not allowed in strict sandbox mode.`
      }
      const fn = functionOf(node)
      if (fn) openFunction(fn)
      const loop = loopOf(node)
      if (loop) {
        if (loop.body.type === "BlockStatement") magic.appendLeft(loop.body.start! + 1, turn)
        else magic.appendLeft(loop.body.start!, `{${turn} `)
      }
      const dynamic = dynamicKey(node)
      if (dynamic) guardKey(dynamic)
      if (node.type === "ObjectPattern") {
        for (const prop of node.properties) {
          if (prop.type === "ObjectProperty" && prop.computed) guardKey(prop.key)
        }
      }
    },
    exit(node) {
      const fn = functionOf(node)
      if (fn) closeFunction(fn)
      const loop = loopOf(node)
      if (loop && loop.body.type !== "BlockStatement") magic.appendLeft(loop.body.end!, " }")
      if (guardedKeys.has(node)) magic.appendLeft(node.end!, ")")
    },
  })
  return refused === undefined ? { code: magic.toString() } : { refused }
}
