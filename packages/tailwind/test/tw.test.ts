import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { defineLayoutProtocol, createSignal, type Child } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { build } from "vite"
import { sunglintSolidCompiler } from "../../compiler/src/vite"
import { sunglintTailwind } from "../src/vite"
import { transformTailwindTsx } from "../src/browser"

test("Tailwind keeps generated runtime helper names fresh across lexical scopes", () => {
  const compiled = transformTailwindTsx(`
import { Rect } from "@sunglint/ui"
const _readTwVariant = 1
export function Responsive({ _mergeTwHostProps, active }) {
  return <Rect class="md:w-10" classList={{ "bg-accent": active() }} />
}
`)
  expect(compiled).toContain("readTwVariant as _readTwVariant2")
  expect(compiled).toContain("mergeTwHostProps as _mergeTwHostProps2")
})

const panel = `
import { Col, Layers, Layout, Rect as Tile, Text } from "@sunglint/ui"

export function Panel() {
  return <Col class="p-3 gap-2">
    <Tile class="w-16 h-8 rounded-md bg-surface" style={{ fill: "accent" }} width={28} />
    <Tile width={28} style={{ fill: "accent" }} class="w-16 h-8 rounded-md bg-surface" />
    <Text class="text-muted-text" text="Capture" />
  </Col>
}

export function Layers() {
  return <Layers class="w-16 p-3" alignment="topStart">
    <Tile class="w-full h-full bg-surface" />
    <Text text="Capture" class="place-self-center" />
    <Text text="LIVE" class="absolute self-start justify-self-end" />
    <Text text="Tools" class="absolute inset-0 place-self-center" sizing="overlay" alignSelf="end" />
  </Layers>
}

export function CustomLayout({ layout }) {
  return <Layout class="p-2 w-24" layout={layout}><Tile class="h-8 bg-surface" /></Layout>
}

export function Effects() {
  return <Col class="group">
    <Tile class="shadow-sm backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity duration-200" />
  </Col>
}

export function Derived({ selected }) {
  return <Tile
    class="h-8 rounded-md"
    classList={{ "bg-accent w-5": selected(), "bg-surface w-2.5": !selected() }}
  />
}
`

const noop = () => {}

function mount<T extends Child>(factory: () => T): HostNode {
  const tree = new FineTree(noop, noop)
  tree.mount(factory)
  return tree.root.children[0]
}

const propsOf = (node: HostNode) => node.spec.props as Record<string, unknown>
const kids = (node: HostNode) => node.layoutChildren.length ? node.layoutChildren : node.children
const styleOf = (node: HostNode) => propsOf(node).style as Record<string, unknown>

test("static and dynamic class lowering compiles to Setup-once host props in development and production builds", async () => {
  const root = mkdtempSync(join(tmpdir(), "sunglint-tw-class-"))
  try {
    mkdirSync(join(root, "node_modules", "@sunglint"), { recursive: true })
    for (const pkg of ["ui", "tailwind"]) {
      const source = fileURLToPath(new URL(`../../${pkg}/`, import.meta.url))
      symlinkSync(source, join(root, "node_modules", "@sunglint", pkg))
    }
    const entry = join(root, "panel.tsx")
    writeFileSync(entry, panel)
    writeFileSync(join(root, "theme.css"), `@theme {
      --theme-base: slate;
      --theme-accent: indigo;
      --color-selection: color-mix(in srgb, var(--color-accent-500) 20%, transparent);
    }`)

    for (const mode of ["production", "development"]) {
      const output = await build({
        configFile: false, root, logLevel: "silent", mode,
        plugins: [sunglintTailwind({ theme: "theme.css" }), sunglintSolidCompiler()],
        build: {
          lib: mode === "production" ? { entry, formats: ["es"] } : false,
          ssr: mode === "development", write: false, minify: false, sourcemap: true,
          rolldownOptions: { input: entry, external: [/^@sunglint\/ui(?:\/|$)/] },
        },
      })
      const bundles = Array.isArray(output) ? output : [output]
      const bundle = bundles.flatMap(result => "output" in result ? result.output : [])
        .find(file => file.type === "chunk" && file.isEntry)
      if (!bundle || bundle.type !== "chunk") throw new Error("Expected an entry chunk.")
      expect(bundle.code).not.toMatch(/@sunglint\/ui\/jsx-(?:dev-)?runtime/)
      expect(bundle.map?.sourcesContent).toContain(panel)
      const filename = join(root, mode + ".mjs")
      writeFileSync(filename, bundle.code)
      const {
        Panel, Layers, CustomLayout, Effects, Derived,
      } = await import(pathToFileURL(filename).href) as {
        Panel(): Child
        Layers(): Child
        CustomLayout(inputs: { layout: unknown }): Child
        Effects(): Child
        Derived(inputs: { selected(): boolean }): Child
      }

      const first = mount(Panel)
      expect(propsOf(first)).toMatchObject({ padding: 12, gap: 8 })
      // JSX attribute order decides precedence: explicit props after class win, class after explicit props wins.
      expect(kids(first).map(propsOf)).toMatchObject([
        { width: 28, height: 32, style: { radius: 6, fill: "accent" } },
        { width: 64, height: 32, style: { radius: 6, fill: "surface" } },
        { text: "Capture", color: "mutedText" },
      ])

      const layers = mount(Layers)
      expect(propsOf(layers)).toMatchObject({ width: 64, padding: 12, alignment: "topStart" })
      expect(kids(layers).map(propsOf)).toMatchObject([
        { style: { fill: "surface" }, width: "100%", height: "100%" },
        { text: "Capture", alignSelf: "center", justifySelf: "center" },
        { text: "LIVE", sizing: "overlay", alignSelf: "start", justifySelf: "end" },
        { text: "Tools", sizing: "overlay", alignSelf: "end", justifySelf: "center" },
      ])

      const layout = defineLayoutProtocol({ measure() { throw new Error("The TSX transform only builds the view description.") } })
      const custom = mount(() => CustomLayout({ layout }))
      expect(propsOf(custom)).toMatchObject({ padding: 8, width: 96, layout })
      expect(propsOf(kids(custom)[0])).toMatchObject({ height: 32, style: { fill: "surface" } })

      const effects = mount(Effects)
      expect(propsOf(effects).hoverGroup).toBe(true)
      expect(propsOf(kids(effects)[0])).toMatchObject({
        opacity: 0,
        groupHover: { opacity: 1 },
        style: { backdropEffect: { name: "blur", params: { blur: 8 } } },
        transition: { opacity: { durationMs: 200 } },
      })
      expect(Reflect.get(styleOf(kids(effects)[0]), "shadow")).toBeArrayOfSize(2)

      const [selected, setSelected] = createSignal(false)
      const tree = new FineTree(noop, noop)
      tree.mount(() => Derived({ selected }))
      const derived = tree.root.children[0]
      expect(propsOf(derived).width).toBe(10)
      expect(styleOf(derived).fill).toBe("surface")
      setSelected(true)
      expect(propsOf(derived).width).toBe(20)
      expect(styleOf(derived).fill).toBe("accent")
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("host static class lowering enforces JSX import scope and compiles aliased/namespace imports", async () => {
  const hook = sunglintTailwind().transform
  const transform = typeof hook === "function" ? hook : hook?.handler
  if (typeof transform !== "function") throw new Error("Expected a Vite transform hook.")
  const context = {
    error(message: string): never { throw new Error(message) },
  } as ThisParameterType<typeof transform>
  const input = `
import { Rect as Tile } from "@sunglint/ui"
import * as UI from "@sunglint/ui"
export const Sample = () => <Tile class="w-16" />
export const Namespace = () => <UI.Rect class="h-8" />
`
  const output = await transform.call(context, input, "/scope.tsx")
  if (!output || typeof output === "string") throw new Error("Expected transformed code.")
  expect(output.code).toBe(transformTailwindTsx(input))
  expect(output.code).toContain("<Tile width={64} />")
  expect(output.code).toContain("<UI.Rect height={32} />")
  expect(output.code).not.toContain("@sunglint/tailwind")

  const nonHost = transformTailwindTsx(`
export const Local = ({ Tile }) => <Tile class="w-16" />
`)
  expect(nonHost).toContain("_twTok(")
  expect(nonHost).not.toContain("width={64}")
})

test("flex-wrap, flex-nowrap, gap-x-*, and gap-y-* compile cleanly on stack targets and reject invalid usage", () => {
  const code = transformTailwindTsx(`
import { Col, Row } from "@sunglint/ui"
export const Chips = () => (
  <Col class="gap-y-3">
    <Row class="flex-wrap gap-x-3 gap-y-2 items-center justify-between" />
    <Row class="flex-nowrap gap-2 gap-x-4" />
  </Col>
)
`)
  expect(code).toBeDefined()
  expect(code).toContain("<Col rowGap={12}>")
  expect(code).toContain('wrap={true}')
  expect(code).toContain('columnGap={12}')
  expect(code).toContain('rowGap={8}')
  expect(code).toContain('wrap={false}')
  expect(code).toContain('gap={8}')
  expect(code).toContain('columnGap={16}')

  expect(() => transformTailwindTsx(`
import { Row } from "@sunglint/ui"
export const Bad = () => <Row class="flex-wrap-reverse" />
`)).toThrow("Unsupported flex-wrap")

  expect(() => transformTailwindTsx(`
import { Rect } from "@sunglint/ui"
export const BadRect = () => <Rect class="flex-wrap" />
`)).toThrow('Use "flex-wrap" or "flex-nowrap" on <Row>.')
})

test("sticky, top-*, and bottom-* compile cleanly for ScrollView sticky headers and reject invalid combinations", () => {
  const code = transformTailwindTsx(`
import { Row, Rect } from "@sunglint/ui"
export const View = () => (
  <>
    <Row class="sticky" />
    <Row class="sticky top-0" />
    <Row class="sticky top-4" />
    <Rect class="sticky bottom-2" />
  </>
)
`)
  expect(code).toContain('sticky={"top"}')
  expect(code).toContain("stickyOffset={16}")
  expect(code).toContain('sticky={"bottom"}')
  expect(code).toContain("stickyOffset={8}")

  expect(() => transformTailwindTsx(`
import { Rect } from "@sunglint/ui"
export const Bad = () => <Rect class="top-4" />
`)).toThrow('Use "top-*" or "bottom-*" together with "sticky".')

  expect(() => transformTailwindTsx(`
import { Row } from "@sunglint/ui"
export const BadBoth = () => <Row class="sticky top-0 bottom-0" />
`)).toThrow('Use either "top-*" or "bottom-*" with "sticky", not both.')
})
