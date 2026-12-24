import { parse } from "@babel/parser"
import type * as t from "@babel/types"
import MagicString from "magic-string"
import { collectPatternNames, visitChildren, walkScoped } from "@sunglint/tailwind/internal/ast-walk"
import { confine } from "./confine.ts"
import type { LiveDiagnostic } from "./live-diagnostics.ts"
import { checkSnippet, type ComponentTable } from "./snippet-check.ts"
import { createSnippetGuard, type SnippetGuard } from "./snippet-guard.ts"
import { harness, shadowedGlobals } from "./snippet-scope.ts"
import { compileSolidTsx, defaultCompilerRuntime, defaultFineRuntime } from "./solid-compiler.ts"

export { formatLiveDiagnostics, type LiveDiagnostic } from "./live-diagnostics.ts"
export type { ComponentTable } from "./snippet-check.ts"
export { createSnippetGuard, SnippetTimeoutError, type SnippetGuard, type SnippetGuardOptions, type SnippetPhase } from "./snippet-guard.ts"

export type LiveImportPolicy =
  | readonly string[]
  | ReadonlySet<string>
  | ((specifier: string) => boolean)

export type LivePreTransform = (source: string, filename: string) => string | undefined

export interface CompileLiveOptions {
  readonly filename?: string
  /** Optional pre-transform executed before JSX compilation (for example `@sunglint/tailwind/browser`). */
  readonly preTransform?: LivePreTransform
  /** Resolves the modules a snippet may import, so that a wrong name can be corrected before the code runs. */
  readonly modules?: LiveModuleResolver
  /** Names a module has but this host keeps to itself. They are explained instead of corrected to a similar name. */
  readonly withheld?: ReadonlySet<string>
  /** The props each component accepts. Others are reported as warnings. */
  readonly components?: ComponentTable
  /** Restrict non-type `import`/`export ... from` specifiers. Compiler helper modules are always permitted. */
  readonly allowedImports?: LiveImportPolicy
  /**
   * `"strict"` confines the code: it may use only an allowlist of globals, every computed property is checked when it is
   * read, loops share a time budget, and timers belong to the snippet's guard. This stops mistakes and overreach in
   * generated code. Code written to attack the host still needs a separate process or iframe. Defaults to `"none"`.
   */
  readonly sandbox?: "none" | "strict"
  /** Wrap export-free snippets whose final statement is an expression (or a single PascalCase component) into a default export. Defaults to `true`. */
  readonly allowBareJsx?: boolean
  readonly runtimeModule?: string
  readonly helperModule?: string
  /** Additional internal compiler helper modules automatically permitted by `allowedImports`. */
  readonly internalHelperModules?: readonly string[]
}

export type LiveModuleResolver = (specifier: string) => Record<string, unknown> | undefined

export type LiveEvaluationResult =
  | {
      readonly ok: true
      readonly exports: Readonly<Record<string, unknown>>
      readonly component?: (props: Record<string, unknown>) => unknown
      readonly componentName?: string
    }
  | {
      readonly ok: false
      readonly diagnostic: LiveDiagnostic
    }

export interface CompiledLiveModule {
  readonly ok: true
  /** Parts of the snippet that will be ignored. It still runs. */
  readonly warnings: readonly LiveDiagnostic[]
  readonly code: string
  readonly imports: readonly string[]
  readonly exportNames: readonly string[]
  /** Run the module. Strict code runs under `guard`, or under one that passes every error on to its caller. */
  evaluate(resolve: LiveModuleResolver, guard?: SnippetGuard): LiveEvaluationResult
}

export type CompileLiveResult =
  | CompiledLiveModule
  | {
      readonly ok: false
      readonly diagnostics: readonly LiveDiagnostic[]
    }

const guardedGlobals = [
  "Object", "Promise", "setTimeout", "setInterval", "requestAnimationFrame", "queueMicrotask",
  "clearTimeout", "clearInterval", "cancelAnimationFrame",
] as const satisfies readonly (keyof SnippetGuard["globals"])[]

const DEFAULT_INTERNAL_HELPERS = [defaultCompilerRuntime, "@sunglint/tailwind/runtime"] as const

function parseLocation(error: unknown): { line?: number; column?: number; message: string } {
  if (error && typeof error === "object") {
    const loc = (error as { loc?: { line?: number; column?: number } }).loc
    const message = error instanceof Error ? error.message : String(error)
    return { line: loc?.line, column: loc?.column, message }
  }
  return { message: String(error) }
}

function nodeDiagnostic(stage: LiveDiagnostic["stage"], message: string, node?: t.Node): LiveDiagnostic {
  const start = node?.loc?.start
  return { stage, message, line: start?.line, column: start?.column }
}

function isAllowedImport(
  specifier: string,
  policy: LiveImportPolicy | undefined,
  internalHelpers: ReadonlySet<string>,
): boolean {
  if (!policy || internalHelpers.has(specifier)) return true
  if (typeof policy === "function") return policy(specifier)
  if (policy instanceof Set) return policy.has(specifier)
  return (policy as readonly string[]).includes(specifier)
}

function hasAnyJsx(node: t.Node): boolean {
  let found = false
  function walk(cur: t.Node): void {
    if (found) return
    if (cur.type === "JSXElement" || cur.type === "JSXFragment") {
      found = true
      return
    }
    visitChildren(cur, child => walk(child))
  }
  walk(node)
  return found
}

/**
 * If a snippet has no exports at all, ergonomically promote either:
 * 1. A trailing JSX expression statement (wrapping non-import statements inside a default component), or
 * 2. A top-level PascalCase function declaration (`function Demo() { ... }`).
 */
function maybeWrapBareSnippet(source: string, ast: t.File): string {
  const body = ast.program.body
  if (body.length === 0) return source
  for (const stmt of body) {
    if (
      stmt.type === "ExportNamedDeclaration" ||
      stmt.type === "ExportDefaultDeclaration" ||
      stmt.type === "ExportAllDeclaration"
    ) {
      return source
    }
  }

  let lastValueIndex = -1
  for (let i = body.length - 1; i >= 0; i--) {
    const stmt = body[i]
    if (
      stmt.type === "TSInterfaceDeclaration" ||
      stmt.type === "TSTypeAliasDeclaration" ||
      stmt.type === "ImportDeclaration"
    ) continue
    lastValueIndex = i
    break
  }
  if (lastValueIndex < 0) return source

  const lastStmt = body[lastValueIndex]
  if (lastStmt.type === "ExpressionStatement" && hasAnyJsx(lastStmt.expression)) {
    const headerParts: string[] = []
    const bodyParts: string[] = []
    for (let i = 0; i < body.length; i++) {
      const stmt = body[i]
      if (
        stmt.type === "ImportDeclaration" ||
        stmt.type === "TSInterfaceDeclaration" ||
        stmt.type === "TSTypeAliasDeclaration"
      ) {
        headerParts.push(source.slice(stmt.start!, stmt.end!))
      } else if (i === lastValueIndex) {
        bodyParts.push(`return (${source.slice(lastStmt.expression.start!, lastStmt.expression.end!)});`)
      } else {
        bodyParts.push(source.slice(stmt.start!, stmt.end!))
      }
    }
    return `${headerParts.join("\n")}\nexport default function __SunglintSnippet(props: Record<string, unknown>) {\n${bodyParts.join("\n")}\n}\n`
  }

  for (const stmt of body) {
    if (stmt.type === "FunctionDeclaration" && !stmt.declare && stmt.id && /^[A-Z]/.test(stmt.id.name)) {
      return `${source}\nexport default ${stmt.id.name};\n`
    }
  }
  return source
}

function removeLeadingTsModifiers(magic: MagicString, source: string, start: number, keyStart: number): void {
  const prefix = source.slice(start, keyStart)
  const cleaned = prefix.replace(/\b(?:public|private|protected|readonly|override|abstract|declare)\b/g, "")
  if (cleaned !== prefix) magic.overwrite(start, keyStart, cleaned)
}

function stripParamsTsSyntax(
  magic: MagicString,
  source: string,
  params: readonly t.Node[],
  diagnostics: LiveDiagnostic[],
): void {
  if (params.length === 0) return
  const first = params[0]
  if (first.type === "Identifier" && first.name === "this") {
    let removeEnd = first.end!
    if (params.length > 1) {
      const between = source.slice(first.end!, params[1].start!)
      const comma = between.indexOf(",")
      if (comma >= 0) removeEnd = first.end! + comma + 1
    } else {
      const after = source.slice(first.end!)
      const match = /^\s*,/.exec(after)
      if (match) removeEnd = first.end! + match[0].length
    }
    magic.remove(first.start!, removeEnd)
  }
  for (const param of params) {
    if (param.type === "TSParameterProperty") {
      diagnostics.push(nodeDiagnostic("compile", "TypeScript parameter properties in constructors are not supported in live modules.", param))
    }
  }
}

function inferEntryComponent(
  exportsObj: Readonly<Record<string, unknown>>,
  exportNames: readonly string[],
): { component?: (props: Record<string, unknown>) => unknown; componentName?: string } {
  if (typeof exportsObj.default === "function") {
    return {
      component: exportsObj.default as (props: Record<string, unknown>) => unknown,
      componentName: exportsObj.default.name || "default",
    }
  }
  for (const name of exportNames) {
    if (/^[A-Z]/.test(name) && typeof exportsObj[name] === "function") {
      return { component: exportsObj[name] as (props: Record<string, unknown>) => unknown, componentName: name }
    }
  }
  for (const name of exportNames) {
    if (typeof exportsObj[name] === "function") {
      return { component: exportsObj[name] as (props: Record<string, unknown>) => unknown, componentName: name }
    }
  }
  return {}
}

/**
 * Compile Sunglint TSX in the browser (zero Node/Vite dependencies):
 * optional pre-transform -> Setup-once JSX lowering -> AST TypeScript erasure ->
 * import allowlist & rewrite -> export collection -> optional strict sandbox validation.
 */
export function compileLiveTsx(source: string, options: CompileLiveOptions = {}): CompileLiveResult {
  const filename = options.filename ?? "snippet.tsx"
  const runtimeModule = options.runtimeModule ?? defaultFineRuntime
  const helperModule = options.helperModule ?? (runtimeModule === defaultFineRuntime ? defaultCompilerRuntime : `${runtimeModule}/compiler-runtime`)
  const sandbox = options.sandbox ?? "none"
  const allowBareJsx = options.allowBareJsx ?? true
  const internalHelpers = new Set<string>([
    ...DEFAULT_INTERNAL_HELPERS,
    helperModule,
    ...(options.internalHelperModules ?? []),
  ])

  let input = source
  let warnings: readonly LiveDiagnostic[] = []
  try {
    const initialAst = parse(input, {
      sourceType: "module",
      sourceFilename: filename,
      plugins: ["typescript", "jsx"],
    })
    const { allowedImports } = options
    const found = checkSnippet(initialAst, {
      strict: sandbox === "strict",
      // Lowering adds this module itself. It builds nodes without the checks that components make.
      allowsImport: specifier => !(sandbox === "strict" && (specifier === helperModule || specifier === defaultCompilerRuntime)) &&
        isAllowedImport(specifier, allowedImports, internalHelpers),
      availableImports: allowedImports && typeof allowedImports !== "function" ? [...allowedImports] : undefined,
      resolve: options.modules,
      withheld: options.withheld,
      components: options.components,
    })
    warnings = found.filter(d => d.severity === "warning")
    if (warnings.length < found.length) return { ok: false, diagnostics: found }
    if (allowBareJsx) input = maybeWrapBareSnippet(input, initialAst)
  } catch (error) {
    const info = parseLocation(error)
    return { ok: false, diagnostics: [{ stage: "parse", ...info }] }
  }

  if (options.preTransform) {
    try {
      const transformed = options.preTransform(input, filename)
      if (transformed !== undefined) input = transformed
    } catch (error) {
      const info = parseLocation(error)
      return { ok: false, diagnostics: [{ stage: "pretransform", ...info }] }
    }
  }

  let tsCode = input
  if (input.includes("<")) {
    const compiled = compileSolidTsx(input, filename, { runtimeModule, helperModule })
    if (compiled) tsCode = compiled.code
  }

  let ast: t.File
  try {
    ast = parse(tsCode, {
      sourceType: "module",
      sourceFilename: filename,
      createParenthesizedExpressions: true,
      plugins: ["typescript"],
    })
  } catch (error) {
    const info = parseLocation(error)
    return { ok: false, diagnostics: [{ stage: "compile", ...info }] }
  }

  const magic = new MagicString(tsCode)
  const diagnostics: LiveDiagnostic[] = []
  const importedModules: string[] = []
  const importedSet = new Set<string>()
  const exportNames: string[] = []
  const exportNameSet = new Set<string>()
  const exportTail: string[] = []
  let tempCounter = 0

  function recordImport(specifier: string, node: t.Node): void {
    if (!isAllowedImport(specifier, options.allowedImports, internalHelpers)) {
      diagnostics.push(nodeDiagnostic("sandbox", `Import from "${specifier}" is not allowed.`, node))
      return
    }
    if (!importedSet.has(specifier)) {
      importedSet.add(specifier)
      importedModules.push(specifier)
    }
  }

  function recordExport(name: string): void {
    if (!exportNameSet.has(name)) {
      exportNameSet.add(name)
      exportNames.push(name)
    }
  }

  const usedNames = new Set<string>()
  const collectNames = (n: t.Node): void => {
    if (n.type === "Identifier") usedNames.add(n.name)
    visitChildren(n, collectNames)
  }
  collectNames(ast)
  const freshReTemp = (): string => {
    let name = `__sunglint_re${tempCounter++}`
    while (usedNames.has(name)) name = `__sunglint_re${tempCounter++}`
    usedNames.add(name)
    return name
  }

  function formatExportAssign(name: string, expr: string): string {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
      ? `__sunglint_exports.${name} = ${expr};`
      : `__sunglint_exports[${JSON.stringify(name)}] = ${expr};`
  }

  function formatBindingProp(imported: string, local: string): string {
    const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(imported) ? imported : JSON.stringify(imported)
    return key === local ? local : `${key}: ${local}`
  }

  walkScoped(ast, {
    enter(node) {
      if (
        node.type === "FunctionDeclaration" ||
        node.type === "FunctionExpression" ||
        node.type === "ArrowFunctionExpression" ||
        node.type === "ObjectMethod" ||
        node.type === "ClassMethod" ||
        node.type === "ClassPrivateMethod"
      ) stripParamsTsSyntax(magic, tsCode, node.params, diagnostics)

      // 1. Remove pure-type statements completely and skip descendants.
      if (
        node.type === "TSInterfaceDeclaration" ||
        node.type === "TSTypeAliasDeclaration" ||
        node.type === "TSDeclareFunction" ||
        node.type === "TSDeclareMethod" ||
        node.type === "TSIndexSignature"
      ) {
        magic.remove(node.start!, node.end!)
        return false
      }
      if (node.type === "TSEnumDeclaration" || node.type === "TSModuleDeclaration") {
        if (node.declare) {
          magic.remove(node.start!, node.end!)
          return false
        }
        diagnostics.push(nodeDiagnostic("compile", `Runtime TypeScript ${node.type === "TSEnumDeclaration" ? "enums" : "namespaces"} are not supported in live modules.`, node))
        return false
      }
      if (
        (node.type === "VariableDeclaration" || node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") &&
        node.declare
      ) {
        magic.remove(node.start!, node.end!)
        return false
      }

      // 2. Rewrite ESM imports to virtual module registry calls.
      if (node.type === "ImportDeclaration") {
        if (node.importKind === "type") {
          magic.remove(node.start!, node.end!)
          return false
        }
        const specifier = node.source.value
        const valueSpecifiers = node.specifiers.filter(s => !(s.type === "ImportSpecifier" && s.importKind === "type"))
        if (node.specifiers.length > 0 && valueSpecifiers.length === 0) {
          magic.remove(node.start!, node.end!)
          return false
        }
        recordImport(specifier, node)
        if (valueSpecifiers.length === 0) {
          magic.overwrite(node.start!, node.end!, `__sunglint_import(${JSON.stringify(specifier)});`)
          return false
        }
        const decls: string[] = []
        const named: string[] = []
        for (const spec of valueSpecifiers) {
          if (spec.type === "ImportDefaultSpecifier") {
            decls.push(`${spec.local.name} = __sunglint_import_default(${JSON.stringify(specifier)})`)
          } else if (spec.type === "ImportNamespaceSpecifier") {
            decls.push(`${spec.local.name} = __sunglint_import(${JSON.stringify(specifier)})`)
          } else if (spec.type === "ImportSpecifier") {
            const imported = spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value
            named.push(formatBindingProp(imported, spec.local.name))
          }
        }
        if (named.length > 0) {
          decls.push(`{ ${named.join(", ")} } = __sunglint_import(${JSON.stringify(specifier)})`)
        }
        magic.overwrite(node.start!, node.end!, `const ${decls.join(", ")};`)
        return false
      }

      // 3. Rewrite ESM exports into `__sunglint_exports` assignments.
      if (node.type === "ExportAllDeclaration") {
        if (node.exportKind === "type") {
          magic.remove(node.start!, node.end!)
          return false
        }
        recordImport(node.source.value, node)
        magic.overwrite(node.start!, node.end!, `Object.assign(__sunglint_exports, __sunglint_import(${JSON.stringify(node.source.value)}));`)
        return false
      }

      if (node.type === "ExportNamedDeclaration") {
        if (node.exportKind === "type") {
          magic.remove(node.start!, node.end!)
          return false
        }
        if (node.source) {
          const specs = node.specifiers.filter(
            (s): s is t.ExportSpecifier => s.type === "ExportSpecifier" && s.exportKind !== "type",
          )
          if (specs.length === 0) {
            magic.remove(node.start!, node.end!)
            return false
          }
          recordImport(node.source.value, node)
          const tmp = freshReTemp()
          const lines = [`const ${tmp} = __sunglint_import(${JSON.stringify(node.source.value)});`]
          for (const spec of specs) {
            const exported = spec.exported.type === "Identifier" ? spec.exported.name : spec.exported.value
            const local = spec.local.type === "Identifier" ? spec.local.name : spec.local.value
            recordExport(exported)
            lines.push(formatExportAssign(exported, `${tmp}[${JSON.stringify(local)}]`))
          }
          magic.overwrite(node.start!, node.end!, lines.join(" "))
          return false
        }
        if (node.declaration) {
          const decl = node.declaration
          if (
            decl.type === "TSInterfaceDeclaration" ||
            decl.type === "TSTypeAliasDeclaration" ||
            decl.type === "TSDeclareFunction"
          ) {
            magic.remove(node.start!, node.end!)
            return false
          }
          magic.remove(node.start!, decl.start!)
          if (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") {
            if (decl.id) {
              recordExport(decl.id.name)
              exportTail.push(formatExportAssign(decl.id.name, decl.id.name))
            }
          } else if (decl.type === "VariableDeclaration") {
            const names = new Set<string>()
            for (const item of decl.declarations) collectPatternNames(item.id, names)
            for (const name of names) {
              recordExport(name)
              exportTail.push(formatExportAssign(name, name))
            }
          }
          return true
        }
        const specs = node.specifiers.filter(
          (s): s is t.ExportSpecifier => s.type === "ExportSpecifier" && s.exportKind !== "type",
        )
        magic.remove(node.start!, node.end!)
        for (const spec of specs) {
          const exported = spec.exported.type === "Identifier" ? spec.exported.name : spec.exported.value
          const local = spec.local.type === "Identifier" ? spec.local.name : spec.local.value
          recordExport(exported)
          exportTail.push(formatExportAssign(exported, local))
        }
        return false
      }

      if (node.type === "ExportDefaultDeclaration") {
        const decl = node.declaration
        recordExport("default")
        if ((decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") && decl.id) {
          magic.remove(node.start!, decl.start!)
          exportTail.push(formatExportAssign("default", decl.id.name))
        } else {
          magic.overwrite(node.start!, decl.start!, "__sunglint_exports.default = ")
        }
        return true
      }

      // 4. Erase inline TypeScript annotations, generics, casts, and class modifiers.
      if (
        node.type === "TSTypeAnnotation" ||
        node.type === "TSTypeParameterDeclaration" ||
        node.type === "TSTypeParameterInstantiation"
      ) {
        magic.remove(node.start!, node.end!)
        return false
      }

      if (node.type === "Identifier" && (node.optional || node.typeAnnotation)) {
        // Erase `?` and/or `: Type` attached directly to an identifier (e.g. `x?: number`).
        const nameEnd = node.start! + node.name.length
        if (node.end! > nameEnd) magic.remove(nameEnd, node.end!)
        return false
      }

      if ((node.type === "ObjectPattern" || node.type === "ArrayPattern") && node.optional) {
        const endBeforeType = node.typeAnnotation ? node.typeAnnotation.start! : node.end!
        const qIndex = tsCode.lastIndexOf("?", endBeforeType - 1)
        if (qIndex >= node.start!) magic.remove(qIndex, qIndex + 1)
      }

      if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "TSNonNullExpression") {
        magic.remove(node.expression.end!, node.end!)
        // Visit only `.expression` (skip `.typeAnnotation`) via a manual skip on `typeAnnotation` above.
        return true
      }

      if (node.type === "TSTypeAssertion") {
        magic.remove(node.start!, node.expression.start!)
        return true
      }

      if (node.type === "TSInstantiationExpression") {
        const typeArgs = (node as { typeArguments?: t.Node | null; typeParameters?: t.Node | null }).typeArguments ??
          (node as { typeParameters?: t.Node | null }).typeParameters
        if (typeArgs) magic.remove(typeArgs.start!, typeArgs.end!)
        return true
      }

      if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
        if (node.type === "ClassDeclaration" && node.abstract) {
          const classIdx = tsCode.indexOf("class", node.start!)
          if (classIdx > node.start!) magic.remove(node.start!, classIdx)
        }
        if (node.implements && node.implements.length > 0) {
          const implStart = tsCode.lastIndexOf("implements", node.implements[0].start!)
          const implEnd = node.implements[node.implements.length - 1].end!
          if (implStart >= node.start!) magic.remove(implStart, implEnd)
        }
      }

      if (node.type === "ClassProperty" || node.type === "ClassMethod") {
        if (node.abstract || (node.type === "ClassProperty" && node.declare)) {
          magic.remove(node.start!, node.end!)
          return false
        }
        removeLeadingTsModifiers(magic, tsCode, node.start!, node.key.start!)
        if (node.type === "ClassProperty" && (node.definite || node.optional)) {
          const markerEnd = node.typeAnnotation ? node.typeAnnotation.start! : node.value ? node.value.start! : node.end!
          const slice = tsCode.slice(node.key.end!, markerEnd)
          const idx = slice.search(/[!?]/)
          if (idx >= 0) magic.remove(node.key.end! + idx, node.key.end! + idx + 1)
        }
      }

      // Skip all remaining TS type nodes that might appear inside `implements` / `typeAnnotation`.
      if (node.type.startsWith("TS")) {
        return false
      }
    },
  })

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics }
  }

  if (exportTail.length > 0) {
    magic.append(`\n${exportTail.join("\n")}\n`)
  }

  let finalCode = magic.toString()

  const paramNames: string[] = [harness.load, harness.loadDefault, harness.exports]
  // Compile the factory function once so syntax issues surface at compile time rather than evaluate time.
  let factory: (...args: unknown[]) => void
  try {
    if (sandbox === "strict") {
      const confined = confine(finalCode)
      if ("refused" in confined) return { ok: false, diagnostics: [{ stage: "sandbox", message: confined.refused }] }
      finalCode = confined.code
      paramNames.push(harness.guard, ...guardedGlobals, ...shadowedGlobals)
    }
    factory = new Function(...paramNames, `"use strict";\n${finalCode}`) as (...args: unknown[]) => void
  } catch (error) {
    const info = parseLocation(error)
    return { ok: false, diagnostics: [{ stage: "compile", message: `Compiled JS syntax error: ${info.message}` }] }
  }

  return {
    ok: true,
    warnings,
    code: finalCode,
    imports: importedModules,
    exportNames,
    evaluate(resolve: LiveModuleResolver, guard: SnippetGuard = createSnippetGuard()): LiveEvaluationResult {
      const exportsObj: Record<string, unknown> = Object.create(null)
      const load = (specifier: string): Record<string, unknown> => {
        const mod = resolve(specifier)
        if (!mod) throw new Error(`Module "${specifier}" is not available in this live runtime.`)
        return mod
      }
      const loadDefault = (specifier: string): unknown => {
        const mod = load(specifier)
        return "default" in mod ? mod.default : mod
      }
      try {
        if (sandbox === "strict") {
          const { globals } = guard
          const previous = guard.enter()
          try {
            factory(load, loadDefault, exportsObj, guard, ...guardedGlobals.map(name => globals[name]))
          } finally {
            guard.leave(previous)
          }
        } else {
          factory(load, loadDefault, exportsObj)
        }
      } catch (error) {
        return {
          ok: false,
          diagnostic: { stage: "runtime", message: error instanceof Error ? error.message : String(error) },
        }
      }
      const { component, componentName } = inferEntryComponent(exportsObj, exportNames)
      return { ok: true, exports: exportsObj, component, componentName }
    },
  }
}
