// bun packages/perf/bench/text-projection.ts [checkout] [label|clip|runs|paragraph|selectable]
// Compare UI projection with the same native font service. No painting or GPU work.
import { strict as assert } from "node:assert"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { loadWindowAddon, nativePlatform } from "../../native/src/gpu/addon"
import { createNativeText } from "../../native/src/text/text"
import { median } from "../src/stats"

const source = (file: string) => pathToFileURL(resolve(process.argv[2] ?? ".", "packages/ui/src", file)).href
const { FineTree, createLayout }: typeof import("../../ui/src/host") = await import(source("host.ts"))
const { createHost, setHostProp }: typeof import("../../ui/src/runtime/host-props") = await import(source("runtime/host-props.ts"))
const addon = loadWindowAddon(nativePlatform()!)
const size = 600
const frames = Array.from({ length: 90 }, (_, step) =>
  Array.from({ length: size }, (_, i) => ((10000 + (i * 79 + step * 139) % 90000) / 100).toFixed(2)))

for (const name of ["label", "clip", "runs", "paragraph", "selectable"]) {
  if (process.argv[3] && name !== process.argv[3]) continue
  const kind = name === "paragraph" || name === "selectable" ? "paragraph" : "text"
  const runs = name === "runs" || name === "paragraph"
  const props = name === "clip" ? { overflow: "clip", maxLines: 1 } : name === "paragraph" ? { selectable: false } : {}
  const { text, lineTextures } = createNativeText(addon, {
    maxTextureDimension2D: 4096, uploadTexture() { throw new Error("Layout uploaded a texture") }, releaseTexture() {},
  })
  const cold: number[] = []
  const edits: number[] = []
  let tree = new FineTree()
  function layout() {
    const layout = createLayout(0, tree.dirtyPaint, text)
    layout.measureRoot(tree.root, 200)
    layout.placeRoot(tree.root, 20000)
  }
  try {
    // Clear application caches between initial layouts. System fonts and the VM stay warm.
    for (const frame of frames.slice(0, 30)) {
      tree.dispose()
      tree = new FineTree()
      text.clearCache()
      const start = performance.now()
      tree.mount(() => frame.map(text => createHost(kind, runs ? { ...props, runs: [{ text }] } : { ...props, text })))
      layout()
      cold.push(performance.now() - start)
    }
    const nodes = tree.root.children
    const paragraphs = nodes.filter(node => node.paragraphCache).length
    assert.equal(nodes.filter(node => node.textCache).length + paragraphs, size)
    for (const [step, frame] of frames.entries()) {
      const start = performance.now()
      for (let i = 0; i < size; i++) {
        if (runs) setHostProp(nodes[i], "runs", [{ text: frame[i] }], tree)
        else setHostProp(nodes[i], "text", frame[i], tree)
      }
      layout()
      if (step >= 30) edits.push(performance.now() - start)
    }
    assert(nodes.every((node, i) => (node.textCache ?? node.paragraphCache)?.text === frames.at(-1)![i]))
    console.log(JSON.stringify({ name, paragraphs, mountLayoutMs: median(cold.slice(10)), editLayoutMs: median(edits) }))
  } finally {
    tree.dispose()
    lineTextures.dispose()
    text.clearCache()
  }
}
