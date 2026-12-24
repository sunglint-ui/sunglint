import type { Child } from "@sunglint/ui"
import { compileLiveTsx } from "../../compiler/src/browser"
import { getDefaultTailwindCompiler, transformTailwindTsx } from "../src/browser"

/** Compile one source for both the regression test and cross-checkout timings. */
export async function variantGrid(
  ui: typeof import("@sunglint/ui"), runtime: typeof import("@sunglint/ui/compiler-runtime"), tw: typeof import("../src/runtime"),
) {
  const compiler = await getDefaultTailwindCompiler()
  const source = transformTailwindTsx(`
    import { Col, Rect } from "@sunglint/ui"
    export default function App(props: { items: number[] }) {
      return <Col>{props.items.map(i => <Rect id={i} class="bg-accent sm:bg-text dark:bg-border" />)}</Col>
    }
  `, { compiler })
  if (!source) throw new Error("Expected a responsive class transform")
  const compiled = compileLiveTsx(source)
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
  let reads = 0
  const modules: Record<string, Record<string, unknown>> = {
    "@sunglint/ui": ui,
    "@sunglint/ui/compiler-runtime": runtime,
    "@sunglint/tailwind/runtime": {
      ...tw, readTwVariant(...args: Parameters<typeof tw.readTwVariant>) { reads++; return tw.readTwVariant(...args) },
    },
  }
  const loaded = compiled.evaluate(id => modules[id])
  if (!loaded.ok) throw new Error(loaded.diagnostic.message)
  return {
    component: loaded.component as (props: Record<string, unknown>) => Child,
    takeReads() {
      const count = reads
      reads = 0
      return count
    },
  }
}
