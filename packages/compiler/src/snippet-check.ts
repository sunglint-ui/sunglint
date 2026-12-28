import type * as t from "@babel/types"
import { significantChildren, walkScoped, type LexicalScope } from "@sunglint/tailwind/internal/ast-walk"
import type { LiveDiagnostic } from "./live-diagnostics.ts"
import { classifyGlobal, forbiddenSyntax, freeReference, harnessNames, writtenRoot } from "./snippet-scope.ts"

/** Module specifier → component → accepted props, as `prop`, `prop=a|b` (only these strings) or `prop=` (no string). */
export type ComponentTable = Readonly<Record<string, Readonly<Record<string, string>>>>

export interface SnippetCheckOptions {
  readonly strict: boolean
  readonly allowsImport: (specifier: string) => boolean
  readonly availableImports?: readonly string[]
  readonly resolve?: (specifier: string) => Record<string, unknown> | undefined
  readonly withheld?: ReadonlySet<string>
  readonly components?: ComponentTable
}

/** What people and models write out of habit, and what Sunglint calls it. */
const habits: Readonly<Record<string, string>> = {
  div: "Col or Row", section: "Col", main: "Col", article: "Col", header: "Row", footer: "Row", nav: "Row", form: "Col",
  ul: "Col with <For>", ol: "Col with <For>", li: "Row", span: "Text", p: "Text", label: "Label", strong: "Text", em: "Text",
  h1: "Heading", h2: "Heading", h3: "Heading", h4: "Heading", button: "Button", input: "Input", textarea: "Textarea",
  select: "Select", img: "Image", svg: "Svg", video: "Video", canvas: "Canvas", table: "Table", a: "Text with runs and href",
  hr: "Separator", br: "a separate Text",
  View: "Col or Row", Box: "Col or Row", Flex: "Row or Col", Stack: "Col", VStack: "Col", HStack: "Row", Center: "Col with items-center justify-center",
  Card: "Col with class=\"rounded-xl border border-border bg-panel p-4\"", Badge: "Text inside a rounded Row", Pressable: "Button",
  useState: "createSignal", useMemo: "createMemo", useEffect: "createEffect", useRef: "a plain variable or createSignal",
  useCallback: "a plain function", useReducer: "createStore", memo: "nothing: components run once", Fragment: "<>…</>",
}

const suggestedModule = (specifier: string): string | undefined =>
  /^(?:react|preact|solid-js|vue|svelte)(?:\/|$)/.test(specifier)
    ? "Sunglint is not React. Import createSignal, createMemo and createEffect from \"@sunglint/ui\"."
    : undefined

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

/** The closest name, when it is close enough to be what was meant. */
export function nearest(name: string, candidates: Iterable<string>): string | undefined {
  const lower = name.toLowerCase()
  let best: string | undefined
  let least = Math.max(1, Math.floor(name.length / 3)) + 1
  for (const candidate of candidates) {
    if (Math.abs(candidate.length - name.length) >= least) continue
    const d = distance(lower, candidate.toLowerCase())
    if (d < least) { least = d; best = candidate }
  }
  return best
}

const parsedProps = new WeakMap<object, Map<string, ReadonlyMap<string, readonly string[] | undefined>>>()

function propsOf(table: ComponentTable, specifier: string, name: string): ReadonlyMap<string, readonly string[] | undefined> | undefined {
  const module = table[specifier]
  if (!module || !Object.hasOwn(module, name)) return undefined
  let cache = parsedProps.get(module)
  if (!cache) parsedProps.set(module, cache = new Map())
  let props = cache.get(name)
  if (!props) {
    props = new Map(module[name].split(" ").filter(Boolean).map(entry => {
      const at = entry.indexOf("=")
      return at < 0 ? [entry, undefined] : [entry.slice(0, at), entry.slice(at + 1).split("|").filter(Boolean)]
    }))
    cache.set(name, props)
  }
  return props
}

function oneOf(values: readonly string[]): string {
  return values.length > 12 ? `${values.slice(0, 12).map(v => `"${v}"`).join(", ")}, …` : values.map(v => `"${v}"`).join(", ")
}

/** Props that take an object, so the table lists its keys instead of accepted strings. */
const objectProps: ReadonlySet<string> = new Set(["style", "transform"])

/** The object literal an attribute is given, directly or as the result of `() => ({ … })`. */
function literalObject(value: t.JSXAttribute["value"]): t.ObjectExpression | undefined {
  let node: t.Node | undefined = value?.type === "JSXExpressionContainer" ? value.expression : undefined
  if (node?.type === "ArrowFunctionExpression") node = node.body
  return node?.type === "ObjectExpression" ? node : undefined
}

/** A literal string an expression is certain to produce. */
function literalString(node: t.Node | null | undefined): string | undefined {
  if (node?.type === "StringLiteral") return node.value
  if (node?.type === "JSXExpressionContainer") return literalString(node.expression)
  return undefined
}

/** True when an expression can only produce text. */
function producesText(node: t.Node): boolean {
  if (node.type === "JSXExpressionContainer") return producesText(node.expression)
  if (node.type === "StringLiteral" || node.type === "TemplateLiteral" || node.type === "NumericLiteral") return true
  return node.type === "BinaryExpression" && node.operator === "+" && (producesText(node.left) || producesText(node.right))
}

function isTypeOnly(node: t.Node): boolean {
  if (!node.type.startsWith("TS")) return false
  return !["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "TSInstantiationExpression", "TSParameterProperty"].includes(node.type)
}

/**
 * Check a snippet as it was written, so that positions and names match what its author sees. Unknown names fail the
 * snippet. Props and children that would be ignored only warn, because the rest of the view is still useful.
 */
export function checkSnippet(ast: t.File, options: SnippetCheckOptions): LiveDiagnostic[] {
  const { strict, resolve, components } = options
  const diagnostics: LiveDiagnostic[] = []
  const imports = new Map<string, { readonly specifier: string; readonly imported?: string }>()
  const reported = new Set<string>()

  function add(node: t.Node, diagnostic: Omit<LiveDiagnostic, "line" | "column">): void {
    diagnostics.push({ ...diagnostic, line: node.loc?.start.line, column: node.loc?.start.column })
  }

  function exporter(name: string): string | undefined {
    for (const specifier of options.availableImports ?? []) {
      const module = resolve?.(specifier)
      // lucide exports thousands of short names. Its icons are worth finding only when nothing else matches.
      if (module && Object.hasOwn(module, name)) return specifier
    }
    return undefined
  }

  const withheldHint = "It belongs to the app that shows this code. Write the view without it."

  function unknownNameHint(name: string): string | undefined {
    if (options.withheld?.has(name)) return withheldHint
    const from = exporter(name)
    if (from) return `Add \`import { ${name} } from "${from}"\`.`
    if (Object.hasOwn(habits, name)) return `Use ${habits[name]}.`
    const close = nearest(name, [...imports.keys(), ...(options.availableImports ?? []).filter(s => s.startsWith("@sunglint/")).flatMap(s => Object.keys(resolve?.(s) ?? {}))])
    return close ? `Did you mean ${close}?` : undefined
  }

  function checkImport(node: t.ImportDeclaration): void {
    if (node.importKind === "type") return
    const specifier = node.source.value
    const values = node.specifiers.filter(s => !(s.type === "ImportSpecifier" && s.importKind === "type"))
    if (node.specifiers.length > 0 && values.length === 0) return
    if (!options.allowsImport(specifier)) {
      add(node, {
        stage: "sandbox", message: `Import from "${specifier}" is not allowed.`,
        hint: suggestedModule(specifier) ?? (options.availableImports?.length ? `Available modules: ${options.availableImports.filter(s => !/runtime$/.test(s)).join(", ")}.` : undefined),
      })
      for (const spec of values) imports.set(spec.local.name, { specifier })
      return
    }
    const module = resolve?.(specifier)
    for (const spec of values) {
      if (spec.type !== "ImportSpecifier") {
        imports.set(spec.local.name, { specifier })
        continue
      }
      const imported = spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value
      imports.set(spec.local.name, { specifier, imported })
      if (!module || Object.hasOwn(module, imported)) continue
      const from = exporter(imported)
      const close = nearest(imported, Object.keys(module))
      add(spec, {
        stage: "check", message: `"${specifier}" has no export named ${imported}.`,
        hint: options.withheld?.has(imported) ? withheldHint
          : from ? `Import ${imported} from "${from}".`
          : Object.hasOwn(habits, imported) ? `Use ${habits[imported]}.`
          : close ? `Did you mean ${close}?` : undefined,
      })
    }
  }

  function checkName(node: t.Identifier, name: string): void {
    const use = classifyGlobal(name)
    if (reported.has(name)) return
    if (strict && use === "platform") {
      reported.add(name)
      add(node, { stage: "sandbox", message: `Access to global "${name}" is not allowed in strict sandbox mode.` })
    } else if (use === "unknown" && (strict || exporter(name))) {
      reported.add(name)
      add(node, { stage: "check", message: `${name} is not defined.`, hint: unknownNameHint(name) })
    }
  }

  function checkElement(node: t.JSXElement, scope: LexicalScope): void {
    const { name: tag, attributes } = node.openingElement
    if (tag.type !== "JSXIdentifier") return
    const { name } = tag
    if (/^[a-z]/.test(name)) {
      if (scope.has(name)) return
      add(tag, {
        stage: "check", message: `Sunglint has no <${name}> element.`,
        hint: Object.hasOwn(habits, name) ? `Use ${habits[name]}.` : "Use a component from \"@sunglint/ui\" or \"@sunglint/components\".",
      })
      return
    }
    if (!scope.has(name)) {
      if (reported.has(name)) return
      reported.add(name)
      add(tag, { stage: "check", message: `${name} is not defined.`, hint: unknownNameHint(name) })
      return
    }
    const source = scope.isShadowed(name) ? undefined : imports.get(name)
    const props = source?.imported && components ? propsOf(components, source.specifier, source.imported) : undefined
    if (!props) return
    for (const attribute of attributes) {
      if (attribute.type !== "JSXAttribute" || attribute.name.type !== "JSXIdentifier") continue
      checkProp(name, attribute, attribute.name.name, props)
    }
    if (props.get("children")?.includes("text")) return
    const text = significantChildren(node.children, true).find(child => child.type === "JSXText" ? child.value.trim() !== "" : producesText(child))
    if (text) add(text, {
      stage: "check", severity: "warning", message: `<${name}> does not draw text children, so this text is lost.`,
      hint: "Wrap it: <Text text=\"…\" />.",
    })
  }

  function checkProp(tag: string, attribute: t.JSXAttribute, name: string, props: ReadonlyMap<string, readonly string[] | undefined>): void {
    if (!props.has(name)) {
      const close = nearest(name, props.keys())
      const hint = close ? `Did you mean ${close}?` : `<${tag}> accepts ${[...props.keys()].filter(p => p !== "children").slice(0, 24).join(", ")}${props.size > 25 ? ", …" : ""}.`
      add(attribute, { stage: "check", severity: "warning", message: `<${tag}> has no prop named ${name}, so it is ignored.`, hint })
      return
    }
    if (name === "children") return
    const accepted = props.get(name)
    if (!accepted) return
    const value = literalString(attribute.value)
    const takesObject = objectProps.has(name)
    if (value !== undefined && (takesObject || accepted.length === 0)) {
      add(attribute, { stage: "check", severity: "warning", message: `${name} on <${tag}> does not take a string.`, hint: `Write ${name}={…}.` })
      return
    }
    if (takesObject) {
      for (const property of literalObject(attribute.value)?.properties ?? []) {
        if (property.type !== "ObjectProperty" || property.computed) continue
        const key = property.key.type === "Identifier" ? property.key.name : literalString(property.key)
        if (key === undefined || accepted.includes(key)) continue
        add(property, {
          stage: "check", severity: "warning", message: `The ${name} of <${tag}> has no key ${key}, so it is ignored.`,
          hint: `Use ${name === "style" ? "a Tailwind class, or " : ""}one of ${accepted.join(", ")}.`,
        })
      }
      return
    }
    if (value === undefined || accepted.includes(value)) return
    const close = nearest(value, accepted)
    add(attribute, {
      stage: "check", severity: "warning", message: `${name} on <${tag}> cannot be "${value}".`,
      hint: `${close ? `Did you mean "${close}"? ` : ""}Accepted: ${oneOf(accepted)}.`,
    })
  }

  for (const statement of ast.program.body) if (statement.type === "ImportDeclaration") checkImport(statement)

  walkScoped(ast, {
    enter(node, scope, parent, key) {
      if (isTypeOnly(node) || node.type === "ImportDeclaration") return false
      if ((node.type === "VariableDeclaration" || node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.declare) return false
      if ((node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") && node.source && node.exportKind !== "type" &&
          !options.allowsImport(node.source.value)) {
        add(node, { stage: "sandbox", message: `Import from "${node.source.value}" is not allowed.` })
        return false
      }
      if (node.type === "JSXElement") checkElement(node, scope)
      if (strict) {
        const refused = forbiddenSyntax(node)
        if (refused) add(node, { stage: "sandbox", message: refused })
        if ((node.type === "Identifier" || node.type === "JSXIdentifier") && harnessNames.has(node.name)) {
          add(node, { stage: "sandbox", message: `The name ${node.name} is reserved.` })
        }
        const root = writtenRoot(node)
        if (root && !scope.isShadowed(root.name)) {
          const shared = imports.get(root.name)?.specifier
          if (shared || (!scope.has(root.name) && classifyGlobal(root.name) === "allowed" && root.name !== "arguments")) {
            add(node, {
              stage: "sandbox", message: `${root.name} is shared with the host and cannot be changed.`,
              hint: "Copy it into a variable of your own first.",
            })
          }
        }
      }
      const name = freeReference(node, scope, parent, key)
      if (name !== undefined) checkName(node as t.Identifier, name)
      return undefined
    },
  })
  return diagnostics
}
