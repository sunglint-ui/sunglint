/**
 * Writes `src/component-table.ts`: the props every styled component and host primitive accepts, as the type checker sees them.
 * Run `bun scripts/build-component-table.ts` after changing a component's props. `--check` only compares.
 */
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "@babel/parser"
import type * as t from "@babel/types"
import { createLiveRegistry } from "../src/index"

const root = fileURLToPath(new URL("..", import.meta.url))
const target = resolve(root, "src/component-table.ts")
const modules = { ui: "@sunglint/ui", components: "@sunglint/components" } as const

/** Each export becomes a mapped type, which declaration output prints in full. */
function probe(names: Record<keyof typeof modules, string[]>): string {
  const lines = [
    ...Object.entries(modules).map(([alias, module]) => `import * as ${alias} from ${JSON.stringify(module)}`),
    `type Keys<P> = P extends unknown ? keyof P : never`,
    `type Get<P, K extends PropertyKey> = P extends unknown ? K extends keyof P ? P[K] : never : never`,
    // The `=` prefix makes a new union, so declaration output spells it out instead of naming an alias.
    // Branded strings such as `rawColor()` results are not written as literals, so only plain literal members remain.
    `type Plain<T> = T extends string ? [keyof T] extends [keyof string] ? T : never : never`,
    `type Literal<T> = string extends T ? "any" : [Plain<T>] extends [never] ? "none" : \`=\${Plain<T>}\``,
    // A signal or function that returns the object adds no key of its own.
    `type ObjectKeys<T> = T extends { get(): unknown } | ((...args: never) => unknown) ? never : keyof T & string`,
    `type Value<P, K extends PropertyKey> = K extends "children" ? (string extends Get<P, K> ? "text" : "any")`,
    `  : K extends "style" | "transform" ? \`keys:\${ObjectKeys<NonNullable<Get<P, K>>>}\` : Literal<NonNullable<Get<P, K>>>`,
    `declare function props<C extends (props: never) => unknown>(component: C): { [K in Keys<Parameters<C>[0]> & string]: Value<Parameters<C>[0], K> }`,
  ]
  for (const alias of Object.keys(modules) as (keyof typeof modules)[]) {
    for (const name of names[alias]) lines.push(`export const ${alias}_${name} = props(${alias}.${name})`)
  }
  return `${lines.join("\n")}\n`
}

function literals(type: t.TSType | undefined): string[] {
  if (type?.type === "TSUnionType") return type.types.flatMap(literals)
  if (type?.type === "TSLiteralType" && type.literal.type === "StringLiteral") return [type.literal.value]
  // A pattern such as `${number}%` accepts more strings than a list can name.
  if (type?.type === "TSTemplateLiteralType") return ["any"]
  throw new Error(`Unexpected ${type?.type} in the emitted prop types.`)
}

function readDeclarations(source: string): Record<string, Record<string, string>> {
  const table: Record<string, Record<string, string>> = { [modules.ui]: {}, [modules.components]: {} }
  for (const statement of parse(source, { sourceType: "module", plugins: [["typescript", { dts: true }]] }).program.body) {
    if (statement.type !== "ExportNamedDeclaration" || statement.declaration?.type !== "VariableDeclaration") continue
    const id = statement.declaration.declarations[0].id as t.Identifier
    const type = (id.typeAnnotation as t.TSTypeAnnotation).typeAnnotation
    if (type.type !== "TSTypeLiteral") throw new Error(`${id.name} did not expand to a list of props.`)
    const [alias, name] = id.name.split("_") as [keyof typeof modules, string]
    table[modules[alias]][name] = type.members.map(member => {
      const { key, typeAnnotation } = member as t.TSPropertySignature
      const prop = key.type === "Identifier" ? key.name : (key as t.StringLiteral).value
      const values = literals(typeAnnotation?.typeAnnotation).sort()
      if (values.includes("any")) return prop
      if (values.length === 1 && values[0] === "none") return `${prop}=`
      if (values.some(value => /[\s|]/.test(value))) return prop
      return `${prop}=${values.map(value => value.replace(/^(?:keys:|=)/, "")).join("|")}`
    }).sort().join(" ")
  }
  return table
}

export async function buildComponentTable(): Promise<string> {
  const registry = await createLiveRegistry({ profile: "generative", tailwind: false })
  const list = (module: string) => Object.entries(registry.resolve(module)!)
    .filter(([name, value]) => /^(?!Primitive)[A-Z][a-z]/.test(name) && typeof value === "function" && !/^class\b/.test(String(value)))
    .map(([name]) => name).sort()
  // The probe must sit inside the package so that its imports resolve.
  const work = resolve(root, ".component-table")
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work)
  try {
    writeFileSync(join(work, "probe.ts"), probe({ ui: list(modules.ui), components: list(modules.components) }))
    writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
      extends: "../tsconfig.json",
      compilerOptions: { noEmit: false, declaration: true, emitDeclarationOnly: true, noErrorTruncation: true, rootDir: "../../..", outDir: "out" },
      include: ["probe.ts"],
    }))
    const result = spawnSync(process.execPath, [resolve(root, "node_modules/typescript/lib/tsc.js"), "-p", join(work, "tsconfig.json")], { encoding: "utf8" })
    if (result.status !== 0) throw new Error(`The type checker rejected the probe:\n${result.stdout}${result.stderr}`)
    const table = readDeclarations(readFileSync(join(work, "out", relative(resolve(root, "../.."), work), "probe.d.ts"), "utf8"))
    return `// Generated by scripts/build-component-table.ts from the components' types. Do not edit.\n` +
      `// Each entry lists the accepted props. \`prop=a|b\` names the only accepted strings, \`prop=\` accepts none, and \`style=\` and \`transform=\` name the accepted keys.\n` +
      `export const componentTable: Readonly<Record<string, Readonly<Record<string, string>>>> = ${JSON.stringify(table, undefined, 2)}\n`
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const next = await buildComponentTable()
  if (process.argv.includes("--check")) {
    if (readFileSync(target, "utf8") !== next) {
      console.error("src/component-table.ts is out of date. Run `bun scripts/build-component-table.ts`.")
      process.exit(1)
    }
  } else writeFileSync(target, next)
}
