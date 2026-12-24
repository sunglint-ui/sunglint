import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, posix, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "@babel/parser"
import type * as t from "@babel/types"
import { REPO_URL } from "./site-meta"

const defaultRepoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)))
const DEFAULT_REF = process.env.SUNGLINT_DOCS_REF || "main"

const PACKAGE_PRIORITY = [
  "@sunglint/ui",
  "@sunglint/components",
  "@sunglint/tailwind",
  "@sunglint/web",
  "@sunglint/testing",
  "@sunglint/compiler",
  "@sunglint/live",
]

export interface ApiPropField {
  readonly name: string
  readonly optional: boolean
  readonly readonly: boolean
  readonly type: string
  readonly defaultValue?: string
  readonly description: string
  readonly line: number
  readonly githubUrl: string
}

export interface ApiExtendRef {
  readonly name: string
  readonly raw: string
}

export interface ApiSymbolDoc {
  readonly name: string
  readonly packageName: string
  readonly kind: "interface" | "type" | "function" | "class" | "const"
  readonly relPath: string
  readonly startLine: number
  readonly endLine: number
  readonly githubUrl: string
  readonly description: string
  readonly extendsList: readonly ApiExtendRef[]
  readonly props: readonly ApiPropField[]
  readonly tsDeclaration: string
  readonly llmsDeclaration?: string
}

interface ParsedFileExports {
  readonly file: string
  readonly source: string
  readonly locals: Map<string, ApiSymbolDoc>
  readonly namedReexports: Array<{ exported: string; imported: string; source: string }>
  readonly localReexports: Array<{ exported: string; local: string }>
  readonly starReexports: string[]
}

function toPosix(p: string): string {
  return p.split(/[\\/]/).join("/")
}

export function buildGithubBlobUrl(relPath: string, startLine?: number, endLine?: number, ref = DEFAULT_REF): string {
  const cleanRel = toPosix(relPath).replace(/^\/+/, "")
  const base = `${REPO_URL}/blob/${ref}/${cleanRel}`
  if (!startLine) return base
  if (endLine && endLine > startLine) return `${base}#L${startLine}-L${endLine}`
  return `${base}#L${startLine}`
}

function cleanJsDocComment(comments: readonly t.Comment[] | null | undefined): {
  description: string
  defaultValue?: string
  internal: boolean
} {
  if (!comments || comments.length === 0) {
    return { description: "", internal: false }
  }
  // Pick the last block comment immediately preceding the node (prefer JSDoc /** ... */).
  const candidate = [...comments].reverse().find(c => c.type === "CommentBlock")
  if (!candidate) return { description: "", internal: false }

  const raw = candidate.value
  const isJsDoc = raw.startsWith("*")
  const lines = (isJsDoc ? raw.slice(1) : raw)
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*\*\s?/, "").trimEnd())

  let internal = false
  let defaultValue: string | undefined
  const bodyLines: string[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (/^@internal\b/.test(trimmed)) {
      internal = true
      continue
    }
    const defaultTag = trimmed.match(/^@default(?:Value)?\s+(.+)$/)
    if (defaultTag) {
      defaultValue = defaultTag[1].trim().replace(/^`([^`]+)`$/, "$1")
      continue
    }
    if (trimmed.startsWith("@")) {
      continue
    }
    bodyLines.push(trimmed)
  }

  const description = bodyLines.join(" ").replace(/\s+/g, " ").trim()
  if (!defaultValue && description) {
    const sentenceDefault = description.match(
      /\bDefaults?\s+to\s+`([^`]+)`|\bDefault:\s*`([^`]+)`/i,
    )
    if (sentenceDefault) {
      defaultValue = (sentenceDefault[1] ?? sentenceDefault[2]).trim()
    }
  }

  return { description, defaultValue, internal }
}

function normalizeTypeText(raw: string): string {
  return raw.replace(/\s*\r?\n\s*/g, " ").replace(/\s{2,}/g, " ").trim()
}

function propKeyName(key: t.Node): string {
  if (key.type === "Identifier") return key.name
  if (key.type === "StringLiteral") return key.value
  if (key.type === "NumericLiteral") return String(key.value)
  return "unknown"
}

function sliceNode(source: string, node: t.Node): string {
  if (node.start == null || node.end == null) return ""
  return source.slice(node.start, node.end)
}

function extractDeclarationWithJsDoc(source: string, stmt: t.Node, comments?: readonly t.Comment[] | null): {
  text: string
  startLine: number
  endLine: number
} {
  const jsdoc = comments ? [...comments].reverse().find(c => c.type === "CommentBlock" && c.value.startsWith("*")) : undefined
  const startOffset = jsdoc && jsdoc.start != null ? jsdoc.start : (stmt.start ?? 0)
  const endOffset = stmt.end ?? source.length
  const startLine = stmt.loc?.start.line ?? 1
  const endLine = stmt.loc?.end.line ?? startLine
  return {
    text: source.slice(startOffset, endOffset).trim(),
    startLine,
    endLine,
  }
}

function extractInterfaceProps(
  source: string,
  relPath: string,
  body: readonly t.TSTypeElement[],
): ApiPropField[] {
  const fields: ApiPropField[] = []
  for (const member of body) {
    const doc = cleanJsDocComment(member.leadingComments)
    if (doc.internal) continue
    const line = member.loc?.start.line ?? 1
    if (member.type === "TSPropertySignature") {
      const name = propKeyName(member.key)
      const typeNode = member.typeAnnotation?.typeAnnotation
      const type = typeNode ? normalizeTypeText(sliceNode(source, typeNode)) : "unknown"
      fields.push({
        name,
        optional: Boolean(member.optional),
        readonly: Boolean(member.readonly),
        type,
        ...(doc.defaultValue !== undefined ? { defaultValue: doc.defaultValue } : {}),
        description: doc.description,
        line,
        githubUrl: buildGithubBlobUrl(relPath, line),
      })
    } else if (member.type === "TSMethodSignature") {
      const name = propKeyName(member.key)
      const params = member.parameters.map(p => sliceNode(source, p)).join(", ")
      const ret = member.typeAnnotation?.typeAnnotation
        ? normalizeTypeText(sliceNode(source, member.typeAnnotation.typeAnnotation))
        : "void"
      fields.push({
        name,
        optional: Boolean(member.optional),
        readonly: false,
        type: `(${params}) => ${ret}`,
        ...(doc.defaultValue !== undefined ? { defaultValue: doc.defaultValue } : {}),
        description: doc.description,
        line,
        githubUrl: buildGithubBlobUrl(relPath, line),
      })
    }
  }
  return fields
}

function extractClassMembers(
  source: string,
  relPath: string,
  body: readonly t.Node[],
): ApiPropField[] {
  const fields: ApiPropField[] = []
  for (const member of body) {
    const doc = cleanJsDocComment((member as { leadingComments?: readonly t.Comment[] | null }).leadingComments)
    if (doc.internal) continue
    const line = member.loc?.start.line ?? 1
    if (member.type === "ClassProperty") {
      if (member.accessibility === "private" || member.accessibility === "protected") continue
      const name = propKeyName(member.key)
      const typeNode = member.typeAnnotation && "typeAnnotation" in member.typeAnnotation
        ? member.typeAnnotation.typeAnnotation
        : undefined
      const type = typeNode ? normalizeTypeText(sliceNode(source, typeNode)) : "unknown"
      fields.push({
        name,
        optional: Boolean(member.optional),
        readonly: Boolean(member.readonly),
        type,
        ...(doc.defaultValue !== undefined ? { defaultValue: doc.defaultValue } : {}),
        description: doc.description,
        line,
        githubUrl: buildGithubBlobUrl(relPath, line),
      })
    } else if (member.type === "ClassMethod" || member.type === "TSDeclareMethod") {
      if (member.accessibility === "private" || member.accessibility === "protected") continue
      if (member.kind === "set") continue
      const name = member.kind === "constructor" ? "constructor" : propKeyName(member.key)
      const params = member.params.map(p => normalizeTypeText(sliceNode(source, p))).join(", ")
      const ret = member.returnType && "typeAnnotation" in member.returnType
        ? normalizeTypeText(sliceNode(source, member.returnType.typeAnnotation))
        : member.kind === "constructor" ? "instance" : "void"
      fields.push({
        name: member.kind === "get" ? `${name} (getter)` : name,
        optional: false,
        readonly: member.kind === "get",
        type: member.kind === "get" ? ret : `(${params}) => ${ret}`,
        ...(doc.defaultValue !== undefined ? { defaultValue: doc.defaultValue } : {}),
        description: doc.description,
        line,
        githubUrl: buildGithubBlobUrl(relPath, line),
      })
    }
  }
  return fields
}

interface RawTypeMeta {
  readonly exported: boolean
  readonly node: t.TSInterfaceDeclaration | t.TSTypeAliasDeclaration
}

function collectTypePropsFromNode(
  typeNode: t.TSType,
  source: string,
  relPath: string,
  rawDecls: ReadonlyMap<string, RawTypeMeta>,
  visited = new Set<string>(),
): ApiPropField[] {
  if (typeNode.type === "TSTypeLiteral") {
    return extractInterfaceProps(source, relPath, typeNode.members)
  }
  if (typeNode.type === "TSIntersectionType") {
    const merged: ApiPropField[] = []
    for (const part of typeNode.types) {
      merged.push(...collectTypePropsFromNode(part, source, relPath, rawDecls, visited))
    }
    return merged
  }
  if (typeNode.type === "TSUnionType") {
    const byName = new Map<string, ApiPropField>()
    for (const part of typeNode.types) {
      let branchFields: ApiPropField[]
      if (part.type === "TSTypeReference" && part.typeName.type === "Identifier") {
        const refName = part.typeName.name
        const local = rawDecls.get(refName)
        if (local && !visited.has(`union:${refName}`)) {
          visited.add(`union:${refName}`)
          branchFields = extractDeclOwnAndFlattenedProps(local.node, source, relPath, rawDecls, visited)
        } else {
          branchFields = []
        }
      } else {
        branchFields = collectTypePropsFromNode(part, source, relPath, rawDecls, visited)
      }
      for (const field of branchFields) {
        if (field.type === "never") continue
        const existing = byName.get(field.name)
        if (!existing) {
          byName.set(field.name, { ...field, optional: true })
        } else if (existing.type !== field.type) {
          const types = existing.type.split(" | ")
          if (!types.includes(field.type)) {
            byName.set(field.name, {
              ...existing,
              optional: existing.optional || field.optional,
              type: `${existing.type} | ${field.type}`,
            })
          }
        }
      }
    }
    return [...byName.values()]
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName.type === "Identifier") {
    const refName = typeNode.typeName.name
    if (refName === "Pick" && typeNode.typeParameters?.params.length === 2) {
      const target = typeNode.typeParameters.params[0]
      const keysParam = typeNode.typeParameters.params[1]
      const pickedKeys = new Set<string>()
      const addKey = (node: t.TSType) => {
        if (node.type === "TSLiteralType" && node.literal.type === "StringLiteral") {
          pickedKeys.add(node.literal.value)
        } else if (node.type === "TSUnionType") {
          for (const item of node.types) addKey(item)
        }
      }
      addKey(keysParam)
      if (target.type === "TSTypeReference" && target.typeName.type === "Identifier") {
        const targetMeta = rawDecls.get(target.typeName.name)
        if (targetMeta && !visited.has(`${target.typeName.name}#pick`)) {
          const allProps = extractDeclOwnAndFlattenedProps(targetMeta.node, source, relPath, rawDecls, visited)
          return allProps.filter(p => pickedKeys.has(p.name))
        }
      }
      return []
    }
    const local = rawDecls.get(refName)
    if (local && !local.exported && !visited.has(refName)) {
      visited.add(refName)
      return extractDeclOwnAndFlattenedProps(local.node, source, relPath, rawDecls, visited)
    }
  }
  return []
}

function extractDeclOwnAndFlattenedProps(
  decl: t.TSInterfaceDeclaration | t.TSTypeAliasDeclaration,
  source: string,
  relPath: string,
  rawDecls: ReadonlyMap<string, RawTypeMeta>,
  visited = new Set<string>(),
): ApiPropField[] {
  const byName = new Map<string, ApiPropField>()
  const addAll = (list: readonly ApiPropField[]) => {
    for (const f of list) {
      if (!byName.has(f.name)) byName.set(f.name, f)
    }
  }

  if (decl.type === "TSInterfaceDeclaration") {
    addAll(extractInterfaceProps(source, relPath, decl.body.body))
    for (const ext of decl.extends ?? []) {
      if (ext.expression.type === "Identifier") {
        const extName = ext.expression.name
        const local = rawDecls.get(extName)
        if (local && !local.exported && !visited.has(extName)) {
          visited.add(extName)
          addAll(extractDeclOwnAndFlattenedProps(local.node, source, relPath, rawDecls, visited))
        }
      }
    }
    return [...byName.values()]
  }

  addAll(collectTypePropsFromNode(decl.typeAnnotation, source, relPath, rawDecls, visited))
  return [...byName.values()]
}

function synthesizeInterfaceTs(
  name: string,
  description: string,
  extendsList: readonly ApiExtendRef[],
  props: readonly ApiPropField[],
): string {
  const lines: string[] = []
  if (description) lines.push(`/** ${description} */`)
  const ext = extendsList.length > 0 ? ` extends ${extendsList.map(e => e.raw).join(", ")}` : ""
  lines.push(`export interface ${name}${ext} {`)
  for (const p of props) {
    if (p.description) lines.push(`  /** ${p.description} */`)
    const ro = p.readonly ? "readonly " : ""
    const opt = p.optional ? "?" : ""
    lines.push(`  ${ro}${p.name}${opt}: ${p.type}`)
  }
  lines.push("}")
  return lines.join("\n")
}

function extractSymbolFromDeclaration(
  decl: t.Declaration,
  outerComments: readonly t.Comment[] | null | undefined,
  stmtNode: t.Node,
  source: string,
  relPath: string,
  packageName: string,
  rawDecls: ReadonlyMap<string, RawTypeMeta>,
): ApiSymbolDoc[] {
  const comments = decl.leadingComments?.length ? decl.leadingComments : outerComments
  const doc = cleanJsDocComment(comments)
  const { text, startLine, endLine } = extractDeclarationWithJsDoc(source, stmtNode, comments)
  const githubUrl = buildGithubBlobUrl(relPath, startLine, endLine)

  if (decl.type === "TSInterfaceDeclaration") {
    const rawExtends = decl.extends ?? []
    const extendsList: ApiExtendRef[] = rawExtends
      .map(ext => {
        const raw = normalizeTypeText(sliceNode(source, ext))
        const name = ext.expression.type === "Identifier"
          ? ext.expression.name
          : raw.replace(/<.*$/, "").trim()
        return { name, raw }
      })
      .filter(ext => {
        const local = rawDecls.get(ext.name)
        return !local || local.exported
      })
    const props = extractDeclOwnAndFlattenedProps(decl, source, relPath, rawDecls)
    const flattenedLocal = extendsList.length < rawExtends.length
    return [
      {
        name: decl.id.name,
        packageName,
        kind: "interface",
        relPath,
        startLine,
        endLine,
        githubUrl,
        description: doc.description,
        extendsList,
        props,
        tsDeclaration: text,
        ...(flattenedLocal && props.length > 0
          ? { llmsDeclaration: synthesizeInterfaceTs(decl.id.name, doc.description, extendsList, props) }
          : {}),
      },
    ]
  }

  if (decl.type === "TSTypeAliasDeclaration") {
    const props = extractDeclOwnAndFlattenedProps(decl, source, relPath, rawDecls)
    return [
      {
        name: decl.id.name,
        packageName,
        kind: "type",
        relPath,
        startLine,
        endLine,
        githubUrl,
        description: doc.description,
        extendsList: [],
        props,
        tsDeclaration: text,
        ...(props.length > 0 && decl.typeAnnotation.type !== "TSTypeLiteral"
          ? { llmsDeclaration: synthesizeInterfaceTs(decl.id.name, doc.description, [], props) }
          : {}),
      },
    ]
  }

  if (decl.type === "FunctionDeclaration" || decl.type === "TSDeclareFunction") {
    if (!decl.id) return []
    const sigEnd = decl.type === "FunctionDeclaration" && decl.body?.start != null
      ? decl.body.start
      : (stmtNode.end ?? source.length)
    const sigText = source.slice(stmtNode.start ?? 0, sigEnd).trim()
    return [
      {
        name: decl.id.name,
        packageName,
        kind: "function",
        relPath,
        startLine,
        endLine,
        githubUrl,
        description: doc.description,
        extendsList: [],
        props: [],
        tsDeclaration: sigText,
      },
    ]
  }

  if (decl.type === "ClassDeclaration" && decl.id) {
    return [
      {
        name: decl.id.name,
        packageName,
        kind: "class",
        relPath,
        startLine,
        endLine,
        githubUrl,
        description: doc.description,
        extendsList: [],
        props: extractClassMembers(source, relPath, decl.body.body),
        tsDeclaration: `export class ${decl.id.name}`,
      },
    ]
  }

  if (decl.type === "VariableDeclaration") {
    const out: ApiSymbolDoc[] = []
    for (const d of decl.declarations) {
      if (d.id.type !== "Identifier") continue
      out.push({
        name: d.id.name,
        packageName,
        kind: "const",
        relPath,
        startLine,
        endLine,
        githubUrl,
        description: doc.description,
        extendsList: [],
        props: [],
        tsDeclaration: text,
      })
    }
    return out
  }

  return []
}

function resolveTsImport(fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined
  const base = resolve(dirname(fromFile), specifier)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) return c
  }
  return undefined
}

function parseModuleFile(absFile: string, repoRoot: string, packageName: string): ParsedFileExports {
  const source = readFileSync(absFile, "utf8")
  const relPath = toPosix(relative(repoRoot, absFile))
  const ast = parse(source, {
    sourceType: "module",
    plugins: absFile.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    attachComment: true,
  })

  const locals = new Map<string, ApiSymbolDoc>()
  const declared = new Map<string, ApiSymbolDoc>()
  const rawDecls = new Map<string, RawTypeMeta>()
  const namedReexports: Array<{ exported: string; imported: string; source: string }> = []
  const localReexports: Array<{ exported: string; local: string }> = []
  const starReexports: string[] = []

  for (const stmt of ast.program.body) {
    if (stmt.type === "TSInterfaceDeclaration" || stmt.type === "TSTypeAliasDeclaration") {
      rawDecls.set(stmt.id.name, { exported: false, node: stmt })
    } else if (
      stmt.type === "ExportNamedDeclaration" &&
      stmt.declaration &&
      (stmt.declaration.type === "TSInterfaceDeclaration" || stmt.declaration.type === "TSTypeAliasDeclaration")
    ) {
      rawDecls.set(stmt.declaration.id.name, { exported: true, node: stmt.declaration })
    }
  }

  for (const stmt of ast.program.body) {
    if (
      stmt.type === "TSInterfaceDeclaration" ||
      stmt.type === "TSTypeAliasDeclaration" ||
      stmt.type === "FunctionDeclaration" ||
      stmt.type === "TSDeclareFunction" ||
      stmt.type === "ClassDeclaration" ||
      stmt.type === "VariableDeclaration"
    ) {
      for (const sym of extractSymbolFromDeclaration(stmt, stmt.leadingComments, stmt, source, relPath, packageName, rawDecls)) {
        declared.set(sym.name, sym)
      }
      continue
    }

    if (stmt.type === "ExportNamedDeclaration") {
      if (stmt.declaration) {
        for (const sym of extractSymbolFromDeclaration(
          stmt.declaration,
          stmt.leadingComments,
          stmt,
          source,
          relPath,
          packageName,
          rawDecls,
        )) {
          locals.set(sym.name, sym)
          declared.set(sym.name, sym)
        }
      } else if (stmt.source) {
        const resolved = resolveTsImport(absFile, stmt.source.value)
        if (!resolved) continue
        for (const spec of stmt.specifiers) {
          if (spec.type !== "ExportSpecifier") continue
          const exported = spec.exported.type === "Identifier" ? spec.exported.name : spec.exported.value
          const imported = spec.local.name
          namedReexports.push({ exported, imported, source: resolved })
        }
      } else {
        for (const spec of stmt.specifiers) {
          if (spec.type !== "ExportSpecifier") continue
          const exported = spec.exported.type === "Identifier" ? spec.exported.name : spec.exported.value
          localReexports.push({ exported, local: spec.local.name })
        }
      }
      continue
    }

    if (stmt.type === "ExportAllDeclaration") {
      const resolved = resolveTsImport(absFile, stmt.source.value)
      if (resolved) starReexports.push(resolved)
    }
  }

  for (const { exported, local } of localReexports) {
    const sym = declared.get(local)
    if (sym) {
      locals.set(exported, exported === sym.name ? sym : { ...sym, name: exported })
    }
  }

  return { file: absFile, source, locals, namedReexports, localReexports, starReexports }
}

function collectPackageExports(
  entryFile: string,
  repoRoot: string,
  packageName: string,
  cache: Map<string, ParsedFileExports>,
  visiting = new Set<string>(),
): Map<string, ApiSymbolDoc> {
  if (visiting.has(entryFile)) return new Map()
  visiting.add(entryFile)

  let parsed = cache.get(entryFile)
  if (!parsed) {
    parsed = parseModuleFile(entryFile, repoRoot, packageName)
    cache.set(entryFile, parsed)
  }

  const exportsMap = new Map<string, ApiSymbolDoc>()
  for (const [name, sym] of parsed.locals) {
    exportsMap.set(name, sym)
  }
  for (const starFile of parsed.starReexports) {
    const nested = collectPackageExports(starFile, repoRoot, packageName, cache, visiting)
    for (const [name, sym] of nested) {
      if (!exportsMap.has(name)) exportsMap.set(name, sym)
    }
  }
  for (const { exported, imported, source } of parsed.namedReexports) {
    const nested = collectPackageExports(source, repoRoot, packageName, cache, visiting)
    const sym = nested.get(imported)
    if (sym) {
      exportsMap.set(exported, exported === sym.name ? sym : { ...sym, name: exported })
    }
  }
  return exportsMap
}

function listTsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) listTsFiles(full, out)
    else if ((entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) && !entry.name.endsWith(".d.ts")) {
      out.push(full)
    }
  }
  return out
}

export class ApiDocsIndex {
  private readonly byQualified = new Map<string, ApiSymbolDoc>()
  private readonly byName = new Map<string, ApiSymbolDoc[]>()

  constructor(readonly repoRoot = defaultRepoRoot) {
    this.build()
  }

  private addSymbol(sym: ApiSymbolDoc): void {
    const key = `${sym.packageName}#${sym.name}`
    if (!this.byQualified.has(key)) {
      this.byQualified.set(key, sym)
    }
    const list = this.byName.get(sym.name) ?? []
    if (!list.some(existing => existing.packageName === sym.packageName)) {
      list.push(sym)
      this.byName.set(sym.name, list)
    }
  }

  private build(): void {
    const packagesDir = join(this.repoRoot, "packages")
    if (!existsSync(packagesDir)) return

    const pkgDirs = readdirSync(packagesDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => join(packagesDir, d.name))

    const pkgEntries: Array<{ name: string; dir: string }> = []
    for (const dir of pkgDirs) {
      const pkgJsonPath = join(dir, "package.json")
      if (!existsSync(pkgJsonPath)) continue
      try {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { name?: string }
        if (pkg.name) pkgEntries.push({ name: pkg.name, dir })
      } catch {
        continue
      }
    }

    pkgEntries.sort((a, b) => {
      const ia = PACKAGE_PRIORITY.indexOf(a.name)
      const ib = PACKAGE_PRIORITY.indexOf(b.name)
      if (ia !== -1 || ib !== -1) {
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib)
      }
      return a.name.localeCompare(b.name)
    })

    const parseCache = new Map<string, ParsedFileExports>()

    // 1. Index barrel entrypoints first so package exports own their canonical names.
    for (const { name: packageName, dir } of pkgEntries) {
      const entry = [join(dir, "src/index.ts"), join(dir, "src/index.tsx")].find(p => existsSync(p))
      if (entry) {
        const exported = collectPackageExports(entry, this.repoRoot, packageName, parseCache)
        for (const sym of exported.values()) {
          this.addSymbol(sym)
        }
      }
    }

    // 2. Fallback scan of all package src files for subpath exports (e.g. compiler, runtime, web).
    for (const { name: packageName, dir } of pkgEntries) {
      for (const file of listTsFiles(join(dir, "src"))) {
        let parsed = parseCache.get(file)
        if (!parsed) {
          parsed = parseModuleFile(file, this.repoRoot, packageName)
          parseCache.set(file, parsed)
        }
        for (const sym of parsed.locals.values()) {
          this.addSymbol(sym)
        }
      }
    }
  }

  resolve(specifier: string): ApiSymbolDoc | undefined {
    const trimmed = specifier.trim()
    const hashIdx = trimmed.indexOf("#")
    if (hashIdx !== -1) {
      const pkg = trimmed.slice(0, hashIdx).trim()
      const symName = trimmed.slice(hashIdx + 1).trim()
      return this.byQualified.get(`${pkg}#${symName}`)
    }
    const candidates = this.byName.get(trimmed)
    return candidates?.[0]
  }

  resolveOrThrow(specifier: string, context?: string): ApiSymbolDoc {
    const found = this.resolve(specifier)
    if (!found) {
      const where = context ? ` (referenced in ${context})` : ""
      throw new Error(`[api-docs] Unknown exported symbol "${specifier}"${where}.`)
    }
    return found
  }
}

let sharedIndex: ApiDocsIndex | undefined

export function getApiDocsIndex(repoRoot = defaultRepoRoot): ApiDocsIndex {
  if (repoRoot === defaultRepoRoot) {
    sharedIndex ??= new ApiDocsIndex(repoRoot)
    return sharedIndex
  }
  return new ApiDocsIndex(repoRoot)
}

export function resetApiDocsCache(): void {
  sharedIndex = undefined
}
