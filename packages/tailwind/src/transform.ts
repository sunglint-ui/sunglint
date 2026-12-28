import { parse, type ParserPlugin } from "@babel/parser"
import type {
  CallExpression, Expression, JSXAttribute, JSXElement, Node, ObjectExpression,
} from "@babel/types"
import MagicString from "magic-string"
import { hostAppearanceProps } from "@sunglint/ui/internal/class-token"
import { significantChildren, walkScoped } from "./ast-walk.ts"
import { fixedColorWarnings, hasRuntimeVars, type CompiledAppearance, type StyleTarget, type TailwindCompiler } from "./compiler.ts"
import {
  emitCompiledAppearance, emitComponentClassToken, emitConditionalStaticClass, emitStaticClass, emitVariantStaticClass,
  resolveHostTarget, type EmitHelpers, type ImportedBinding,
} from "./tw-spread.ts"

export const tailwindPackage = "@sunglint/tailwind"

/** Fast pre-check before parsing: matches `@sunglint/tailwind` imports, JSX `class=` / `className=` / `classList=` / `backdropClass=`, or `cva(`. */
export function hasTailwindSyntax(code: string): boolean {
  return code.includes(tailwindPackage) || /\b(?:backdropC|c)lass(?:Name|List)?\s*=/.test(code) || /\bcva\s*\(/.test(code)
}

export interface TransformTailwindOptions {
  extension?: string
  rootFontSize?: number
  warn?(message: string, position: number): void
}

export class TailwindTransformError extends Error {
  readonly loc: { line: number; column: number }
  readonly pos: number

  constructor(message: string, pos: number, code: string) {
    super(message)
    this.pos = pos
    const lines = code.slice(0, pos).split(/\r\n?|\n/)
    this.loc = { line: lines.length, column: lines.at(-1)!.length }
  }
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

function isPascalCaseElement(element: JSXElement): boolean {
  const { name } = element.openingElement
  if (name.type === "JSXIdentifier") return /^[A-Z]/.test(name.name)
  if (name.type === "JSXMemberExpression") return true
  return false
}

function staticStringValue(node: Node | null | undefined): string | undefined {
  if (!node) return undefined
  if (node.type === "StringLiteral") return node.value
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked ?? undefined
  return undefined
}

function attrExpression(attr: JSXAttribute): Expression | undefined {
  if (!attr.value) return undefined
  if (attr.value.type === "StringLiteral") return attr.value
  if (attr.value.type === "JSXExpressionContainer" && attr.value.expression.type !== "JSXEmptyExpression") {
    return attr.value.expression
  }
  return undefined
}

function objectKeyString(prop: ObjectExpression["properties"][number]): string | undefined {
  if (prop.type !== "ObjectProperty" || prop.computed) return undefined
  if (prop.key.type === "StringLiteral") return prop.key.value
  if (prop.key.type === "Identifier") return prop.key.name
  return undefined
}

export function transformTailwind(
  code: string, compiler: TailwindCompiler, { extension = "tsx", rootFontSize, warn }: TransformTailwindOptions = {},
) {
  if (!hasTailwindSyntax(code)) return
  if (rootFontSize !== undefined && (!Number.isFinite(rootFontSize) || rootFontSize <= 0)) {
    throw new Error("rootFontSize must be a positive number.")
  }

  const plugins: ParserPlugin[] = []
  if (extension.includes("ts")) plugins.push("typescript")
  if (extension.endsWith("x")) plugins.push("jsx")
  const ast = parse(code, { sourceType: "module", plugins })
  const imports = new Map<string, ImportedBinding>()
  const cnBindings = new Set<string>()
  const cvaBindings = new Set<string>()
  for (const declaration of ast.program.body) {
    if (declaration.type !== "ImportDeclaration" || declaration.importKind === "type") continue
    for (const specifier of declaration.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue
      const local = specifier.local.name
      imports.set(local, { declaration, specifier })
      if (declaration.source.value !== tailwindPackage || specifier.type !== "ImportSpecifier") continue
      const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
      if (imported === "cn") cnBindings.add(local)
      else if (imported === "cva") cvaBindings.add(local)
    }
  }

  const source = new MagicString(code)
  const names = new Set<string>()
  const edits: (() => void)[] = []
  const cnCalls = new Set<CallExpression>()
  const localCalls = new Set<CallExpression>()
  function fail(message: string, position: number): never {
    throw new TailwindTransformError(message, position, code)
  }

  // Schedule in post-order. An outer rewrite reads inner edits, including calls inside conditions and spreads.
  walkScoped(ast, {
    enter(node) {
      if (node.type === "Identifier" || node.type === "JSXIdentifier") names.add(node.name)
    },
    exit(node, scope) {
      if (node.type === "JSXElement" && isPascalCaseElement(node)) {
        const target = resolveHostTarget(node, local => scope.isShadowed(local) ? undefined : imports.get(local))
        edits.push(() => compileElement(node, target))
      } else if (node.type === "CallExpression" && node.callee.type === "Identifier") {
        const name = node.callee.name
        if (scope.isShadowed(name)) {
          if (name === "cn" || name === "clsx" || name === "cx") localCalls.add(node)
        } else if (cnBindings.has(name)) {
          cnCalls.add(node)
          edits.push(() => compileArguments(node))
        } else if (cvaBindings.has(name) || (name === "cva" && node.arguments[1]?.type === "ObjectExpression" &&
            node.arguments[1].properties.some(p => objectKeyString(p) === "variants"))) {
          edits.push(() => compileRecipe(node))
        }
      }
    },
  })
  if (!edits.length) return

  function uid(name: string): string {
    const base = "_" + name
    let candidate = base
    for (let suffix = 2; names.has(candidate); suffix++) candidate = base + suffix
    names.add(candidate)
    return candidate
  }

  let readVariant: string | undefined
  let mergeHostHelper: string | undefined
  let cnHelper: string | undefined
  let twTokHelper: string | undefined
  let twBoxHelper: string | undefined
  let twStyleHelper: string | undefined
  const helpers: EmitHelpers = {
    readVariant: () => readVariant ??= uid("readTwVariant"),
    twTok: () => twTokHelper ??= uid("twTok"),
    twBox: () => twBoxHelper ??= uid("twBox"),
    twStyle: () => twStyleHelper ??= uid("twStyle"),
  }
  const useMergeHost = () => mergeHostHelper ??= uid("mergeTwHostProps")
  const useCnHelper = () => cnHelper ??= uid("cn")

  function warnAppearance(label: string, appearance: CompiledAppearance | undefined, pos: number): void {
    if (!warn || !appearance) return
    for (const warning of fixedColorWarnings(appearance)) warn(`${label}: ${warning}`, pos)
  }

  function compileHostClasses(target: StyleTarget, classes: string, pos: number): CompiledAppearance {
    try {
      const props = compiler.style(target, classes, false, rootFontSize, "patch")
      warnAppearance(`class="${classes}"`, props, pos)
      return props
    } catch (error) {
      return fail(`class="${classes}": ${errorMessage(error)}`, pos)
    }
  }

  function compileToken(classes: string, pos: number, target?: StyleTarget): string {
    if (target) {
      const patch = compileHostClasses(target, classes, pos)
      return emitComponentClassToken(target === "text" ? { text: patch } : { box: patch }, helpers)
    }
    try {
      const compiled = compiler.componentStyle(classes, false, rootFontSize)
      warnAppearance(`class="${classes}"`, compiled.box, pos)
      warnAppearance(`class="${classes}"`, compiled.text, pos)
      return emitComponentClassToken(compiled, helpers)
    } catch (error) {
      return fail(`class="${classes}": ${errorMessage(error)}`, pos)
    }
  }

  const read = (node: Node) => source.slice(node.start!, node.end!)
  function compileArguments(call: CallExpression): void {
    for (const arg of call.arguments) compileValue(arg)
  }

  // Rewrite only class-valued leaves. Tests, short-circuit guards, parentheses, comments and argument boundaries
  // stay in the original source. Moving an expression to a new list position always adds parentheses.
  function compileValue(node: Node, target?: StyleTarget): void {
    const literal = staticStringValue(node)
    if (literal !== undefined) {
      if (!literal) return // "" is falsy but non-nullish.
      source.overwrite(node.start!, node.end!, compileToken(literal, node.start!, target))
      return
    }
    switch (node.type) {
      case "ConditionalExpression":
        compileValue(node.consequent, target)
        compileValue(node.alternate, target)
        break
      case "LogicalExpression":
        if (node.operator !== "&&") compileValue(node.left, target)
        compileValue(node.right, target)
        break
      case "SequenceExpression":
        compileValue(node.expressions.at(-1)!, target)
        break
      case "TSAsExpression": case "TSSatisfiesExpression": case "TSNonNullExpression":
      case "TSTypeAssertion": case "ParenthesizedExpression":
        compileValue(node.expression, target)
        break
      case "ArrayExpression":
        for (const item of node.elements) if (item) compileValue(item, target)
        break
      case "SpreadElement":
        if (node.argument.type === "ArrayExpression") compileValue(node.argument, target)
        break
      case "TemplateLiteral": {
        const parts: string[] = []
        for (let i = 0; i < node.quasis.length; i++) {
          const quasi = node.quasis[i]
          const text = quasi.value.cooked?.trim()
          if (text) parts.push(compileToken(text, quasi.start!, target))
          const expr = node.expressions[i]
          if (expr) {
            compileValue(expr, target)
            parts.push(`(${read(expr)})`)
          }
        }
        source.overwrite(node.start!, node.end!, combine(parts))
        break
      }
      case "CallExpression":
        if (cnCalls.has(node)) break
        if (localCalls.has(node)) break
        if (node.callee.type === "Identifier" && ["cn", "clsx", "cx"].includes(node.callee.name)) {
          compileArguments(node)
        } else if (node.arguments.length === 1 && node.arguments[0].type === "ObjectExpression") {
          compileClassOptions(node.arguments[0])
        }
        break
    }
  }

  function compileClassOptions(options: ObjectExpression) {
    for (const field of options.properties) {
      const key = objectKeyString(field)
      if (field.type === "ObjectProperty" && (key === "class" || key === "className")) compileValue(field.value)
    }
  }

  function compileRecipe(call: CallExpression): void {
    const [base, config] = call.arguments
    if (base) compileValue(base)
    if (config?.type !== "ObjectExpression") return
    for (const prop of config.properties) {
      if (prop.type !== "ObjectProperty") continue
      const key = objectKeyString(prop)
      if (key === "variants" && prop.value.type === "ObjectExpression") {
        for (const group of prop.value.properties) {
          if (group.type !== "ObjectProperty" || group.value.type !== "ObjectExpression") continue
          for (const option of group.value.properties) if (option.type === "ObjectProperty") compileValue(option.value)
        }
      } else if (key === "compoundVariants" && prop.value.type === "ArrayExpression") {
        for (const entry of prop.value.elements) if (entry?.type === "ObjectExpression") compileClassOptions(entry)
      }
    }
  }

  function combine(parts: string[]): string {
    return !parts.length ? "undefined" : parts.length === 1 ? parts[0] : `${useCnHelper()}(${parts.join(",")})`
  }

  function classList(attr: JSXAttribute, target?: StyleTarget): string[] {
    const expr = attrExpression(attr)
    if (expr?.type !== "ObjectExpression") {
      fail('classList expects an object literal such as classList={{ "bg-accent": active() }}.', attr.start!)
    }
    const parts: string[] = []
    for (const prop of expr.properties) {
      const key = objectKeyString(prop)
      if (prop.type !== "ObjectProperty" || key === undefined) {
        fail("classList keys must be static Tailwind class strings.", prop.start ?? attr.start!)
      }
      if (!key.trim()) continue
      const value = target
        ? emitCompiledAppearance(compileHostClasses(target, key, prop.key.start!), helpers, target !== "text")
        : compileToken(key, prop.key.start!)
      parts.push(`((${read(prop.value)})?(${value}):undefined)`)
    }
    return parts
  }

  // Only a closed call to an imported cn can be folded here. A reusable cn result must retain its operations.
  function staticComposition(call: CallExpression, target: StyleTarget): CompiledAppearance[] | undefined {
    const isText = target === "text"
    const patches: CompiledAppearance[] = []
    function visit(value: Node | null): boolean {
      if (!value || value.type === "NullLiteral" || (value.type === "BooleanLiteral" && !value.value)) return true
      if (value.type === "CallExpression" && cnCalls.has(value)) return value.arguments.every(visit)
      if (value.type === "ArrayExpression") return value.elements.every(visit)
      const text = staticStringValue(value)
      if (text === undefined) return false
      // This leaf was compiled and validated by the post-order visit to cn.
      const compiled = compiler.componentStyle(text, false, rootFontSize)
      const patch = compiled[isText ? "text" : "box"]
      if (patch) patches.push(patch)
      return true
    }
    return visit(call) ? patches : undefined
  }

  function unwrapExpr(node: Node): Node {
    let cur = node
    while (
      cur.type === "ParenthesizedExpression" ||
      cur.type === "TSAsExpression" ||
      cur.type === "TSSatisfiesExpression" ||
      cur.type === "TSNonNullExpression" ||
      cur.type === "TSTypeAssertion"
    ) cur = cur.expression
    return cur
  }

  function staticBranchPatch(node: Node, target: StyleTarget, fromCn: boolean): CompiledAppearance[] | undefined {
    const cur = unwrapExpr(node)
    if (cur.type === "NullLiteral" || (cur.type === "BooleanLiteral" && !cur.value) ||
        (cur.type === "Identifier" && cur.name === "undefined")) {
      return []
    }
    const text = staticStringValue(cur)
    if (text === undefined) return undefined
    if (!text.trim()) return []
    if (fromCn) {
      const compiled = compiler.componentStyle(text, false, rootFontSize)
      const p = compiled[target === "text" ? "text" : "box"]
      return p ? [p] : []
    }
    return [compileHostClasses(target, text, cur.start!)]
  }

  function conditionalComposition(
    node: Node,
    target: StyleTarget,
  ): { testCode: string; truePatches: CompiledAppearance[]; falsePatches: CompiledAppearance[] } | undefined {
    const cur = unwrapExpr(node)
    if (cur.type === "ConditionalExpression") {
      const truePatches = staticBranchPatch(cur.consequent, target, false)
      const falsePatches = staticBranchPatch(cur.alternate, target, false)
      if (!truePatches || !falsePatches) return undefined
      return { testCode: read(cur.test), truePatches, falsePatches }
    }
    if (cur.type === "LogicalExpression" && cur.operator === "&&") {
      const truePatches = staticBranchPatch(cur.right, target, false)
      if (!truePatches) return undefined
      return { testCode: read(cur.left), truePatches, falsePatches: [] }
    }
    if (cur.type === "CallExpression" && cnCalls.has(cur)) {
      const prefix: CompiledAppearance[] = []
      const suffix: CompiledAppearance[] = []
      let cond: { testCode: string; truePatches: CompiledAppearance[]; falsePatches: CompiledAppearance[] } | undefined
      for (const arg of cur.arguments) {
        const inner = unwrapExpr(arg)
        if (!cond && inner.type === "ConditionalExpression") {
          const tp = staticBranchPatch(inner.consequent, target, true)
          const fp = staticBranchPatch(inner.alternate, target, true)
          if (!tp || !fp) return undefined
          cond = { testCode: read(inner.test), truePatches: tp, falsePatches: fp }
          continue
        }
        if (!cond && inner.type === "LogicalExpression" && inner.operator === "&&") {
          const tp = staticBranchPatch(inner.right, target, true)
          if (!tp) return undefined
          cond = { testCode: read(inner.left), truePatches: tp, falsePatches: [] }
          continue
        }
        const staticParts = staticBranchPatch(inner, target, true)
        if (!staticParts) return undefined
        ;(cond ? suffix : prefix).push(...staticParts)
      }
      if (!cond) return undefined
      return {
        testCode: cond.testCode,
        truePatches: [...prefix, ...cond.truePatches, ...suffix],
        falsePatches: [...prefix, ...cond.falsePatches, ...suffix],
      }
    }
    return undefined
  }

  function compileElement(node: JSXElement, target?: StyleTarget): void {
    const attrs = node.openingElement.attributes
    const classes: JSXAttribute[] = []
    for (const attr of attrs) {
      if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") continue
      const name = attr.name.name
      if (name === "class" || name === "className" || name === "classList") classes.push(attr)
      if (name === "backdropClass") {
        const expr = attrExpression(attr)
        if (expr) {
          compileValue(expr)
          source.overwrite(attr.start!, attr.end!, `backdropClass={${read(expr)}}`)
        }
      }
    }
    if (!classes.length) return
    const first = classes[0]
    if (!target) {
      const parts: string[] = []
      for (const attr of classes) {
        if (attr.name.name === "classList") parts.push(...classList(attr))
        else {
          const expr = attrExpression(attr)
          if (expr) {
            compileValue(expr)
            const value = read(expr)
            // A forwarded prop belongs to the component API, including its original className spelling.
            if (classes.length === 1 && value === code.slice(expr.start!, expr.end!)) return
            parts.push(`(${value})`)
          }
        }
      }
      const attrName = classes.length === 1 && first.name.name === "className" ? "className" : "class"
      source.overwrite(first.start!, first.end!, `${attrName}={${combine(parts)}}`)
      for (const attr of classes.slice(1)) source.remove(attr.start!, attr.end!)
      return
    }

    const isText = target === "text"
    const spreads = attrs.some(attr => attr.type === "JSXSpreadAttribute")
    const single = classes.length === 1 && first.name.name !== "classList" ? attrExpression(first) : undefined
    const literal = staticStringValue(single)
    const patch = literal === undefined ? undefined : compileHostClasses(target, literal, first.start!)
    if (!spreads && single && !attrs.some(a => a.type === "JSXAttribute" && a.name.name === "vars")) {
      const patches = patch ? [patch] : single.type === "CallExpression" && cnCalls.has(single)
        ? staticComposition(single, target) : undefined
      if (patches && !patches.some(p => p.variants || hasRuntimeVars(p)) &&
          emitStaticClass(source, attrs, first, patches, isText)) return
      if (patches && patches.length === 1 && patches[0].variants && !hasRuntimeVars(patches[0]) &&
          emitVariantStaticClass(source, attrs, first, patches[0], isText, helpers)) return
      if (!patches) {
        const cond = conditionalComposition(single, target)
        if (cond &&
            !cond.truePatches.some(p => p.variants || hasRuntimeVars(p)) &&
            !cond.falsePatches.some(p => p.variants || hasRuntimeVars(p)) &&
            emitConditionalStaticClass(source, attrs, first, cond.testCode, cond.truePatches, cond.falsePatches, isText)) {
          return
        }
      }
    }

    const segments: string[] = []
    const merged: typeof attrs = []
    const textChildrenFromProps = isText && spreads && significantChildren(node.children, true).length === 0
    for (const attr of attrs) {
      if (attr.type === "JSXSpreadAttribute") {
        segments.push(`(${read(attr.argument)})`)
        merged.push(attr)
        continue
      }
      if (attr.name.type !== "JSXIdentifier") continue
      const name = attr.name.name
      if (name === "class" || name === "className") {
        const expr = attrExpression(attr)
        const text = staticStringValue(expr)
        if (text !== undefined) {
          const value = patch ?? compileHostClasses(target, text, attr.start!)
          segments.push(emitCompiledAppearance(value, helpers, !isText))
        } else if (expr) {
          compileValue(expr, target)
          segments.push(`(${read(expr)})`)
        }
      } else if (name === "classList") {
        segments.push(...classList(attr, target))
      } else if (hostAppearanceProps.has(name) || (spreads && name !== "key" && (name !== "children" || textChildrenFromProps))) {
        const expr = attrExpression(attr)
        const value = !expr ? "true" : expr.type === "StringLiteral" ? JSON.stringify(expr.value) : `(${read(expr)})`
        // Keep explicit writers lazy when an opaque spread can override them.
        segments.push(spreads ? `{get ${JSON.stringify(name)}(){return ${value}}}` : `{${name}:${value}}`)
      } else continue
      merged.push(attr)
    }
    const [head, ...rest] = merged
    if (segments.length) source.overwrite(head.start!, head.end!, `{...${useMergeHost()}([${segments.join(",")}],${isText}${spreads ? ",true" : ""})}`)
    else source.remove(head.start!, head.end!)
    for (const attr of rest) source.remove(attr.start!, attr.end!)
  }

  for (const edit of edits) edit()

  const runtimeImports: string[] = []
  if (readVariant) runtimeImports.push(`readTwVariant as ${readVariant}`)
  if (mergeHostHelper) runtimeImports.push(`mergeTwHostProps as ${mergeHostHelper}`)
  if (cnHelper) runtimeImports.push(`cn as ${cnHelper}`)
  if (twTokHelper) runtimeImports.push(`twTok as ${twTokHelper}`)
  if (twBoxHelper) runtimeImports.push(`twBox as ${twBoxHelper}`)
  if (twStyleHelper) runtimeImports.push(`twStyle as ${twStyleHelper}`)

  if (runtimeImports.length > 0) {
    source.appendLeft(ast.program.body[0].start!, `import { ${runtimeImports.join(", ")} } from "${tailwindPackage}/runtime";\n`)
  }
  if (source.hasChanged()) return { source, usesStyles: true }
}
