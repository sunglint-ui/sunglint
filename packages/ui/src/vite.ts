import { normalizePath, parseSync, type Plugin } from "vite"
import type { ApplicationTarget } from "./application"

const bootstrap = "virtual:sunglint/application"
const resolvedBootstrap = "\0" + bootstrap
/** Select the target's loader before Vite follows application imports. */
export function sunglintApplications(target?: ApplicationTarget, entry = "/src/main.tsx"): Plugin {
  let entryFile: string
  let activeTarget: ApplicationTarget
  let nativeHost: boolean
  return {
    name: "sunglint-applications",
    config(_, { mode, isSsrBuild }) {
      nativeHost = mode === "native-dev" || mode === "native-package"
      activeTarget = target ?? (nativeHost || isSsrBuild ? "desktop" : "web")
      if (activeTarget === "desktop") return {
        build: { ssr: true, rolldownOptions: { input: { main: bootstrap } } },
      }
    },
    configResolved(config) {
      entryFile = normalizePath(config.root).replace(/\/$/, "") + entry
    },
    resolveId(id) {
      if (id === bootstrap) return resolvedBootstrap
    },
    load(id) {
      if (id !== resolvedBootstrap) return
      if (activeTarget === "desktop" && nativeHost) return `export { default } from ${JSON.stringify(entry)}`
      const declaration = `import applications from ${JSON.stringify(entry)}`
      return activeTarget === "web" ? `
${declaration}
import { runWebApplication } from "@sunglint/web"
let mounted = await runWebApplication(applications)
if (import.meta.hot) {
  let pending = Promise.resolve()
  import.meta.hot.accept(${JSON.stringify(entry)}, next => {
    if (!next) return
    pending = pending.then(async () => {
      if (!mounted) mounted = await runWebApplication(next.default)
      else if (!await mounted.reload(next.default)) import.meta.hot.invalidate()
    }).catch(console.error)
  })
  import.meta.hot.dispose(() => mounted?.dispose())
}
` : `
${declaration}
import { runDesktopApplication } from "@sunglint/native/app"
await runDesktopApplication(applications, import.meta.url)
`
    },
    transform(source, id) {
      if (id !== entryFile) return
      return { code: selectApplicationTarget(source, id, activeTarget), map: null }
    },
    transformIndexHtml: {
      order: "pre",
      handler() {
        if (activeTarget !== "web") return
        return [{ tag: "script", attrs: { type: "module" }, children: `import "${bootstrap}"`, injectTo: "body" }]
      },
    },
  }
}

/** Remove other platform loaders before either bundler follows their imports. */
export function selectApplicationTarget(source: string, filename: string, target: ApplicationTarget): string {
  const { program, errors } = parseSync(filename, source)
  if (errors.length) throw new Error(`${filename}: ${errors[0].message}`)
  let registry = program.body.find(node => node.type === "ExportDefaultDeclaration")?.declaration
  while (registry?.type === "TSAsExpression" || registry?.type === "TSSatisfiesExpression") registry = registry.expression
  if (registry?.type !== "ObjectExpression") {
    throw new Error(`${filename}: Default-export an object with lazy web or desktop Application loaders.`)
  }
  const targets = new Set<string>()
  let selected: string | undefined
  for (const property of registry.properties) {
    if (property.type !== "Property" || property.computed || property.method ||
        (property.value.type !== "ArrowFunctionExpression" && property.value.type !== "FunctionExpression")) {
      throw new Error(`${filename}: Declare each Application as an inline loader that imports its module.`)
    }
    const key = property.key.type === "Identifier" ? property.key.name
      : property.key.type === "Literal" ? property.key.value : undefined
    if (key !== "web" && key !== "desktop") throw new Error(`${filename}: Expected a web or desktop Application.`)
    if (targets.has(key)) throw new Error(`${filename}: Duplicate "${key}" Application.`)
    targets.add(key)
    if (key === target) selected = source.slice(property.start, property.end)
  }
  if (selected === undefined) throw new Error(`${filename}: No Application declared for "${target}".`)
  return source.slice(0, registry.start) + "{ " + selected + " }" + source.slice(registry.end)
}
