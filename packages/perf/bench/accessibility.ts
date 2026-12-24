// bun packages/perf/bench/accessibility.ts [checkout] [samples] [macos.node]
// What one accessibility publication costs: `tree` is `AccessibilityTree.update`, `bridge` is the host call that
// copies the snapshot out of JavaScript. The addon needs no window, because it reads the list before it looks for one.
import { strict as assert } from "node:assert"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { ViewHost } from "../../ui/src"
import type { AccessibilityNode, FocusConnection, SceneInteraction } from "../../ui/src/host"
import { median } from "../src/stats"

const checkout = resolve(process.argv[2] ?? ".")
const samples = Number(process.argv[3] ?? 60)
assert(Number.isSafeInteger(samples) && samples > 0)
const addon: { setWindowAccessibility(id: number, nodes: readonly AccessibilityNode[]): void } | undefined =
  process.argv[4] ? createRequire(import.meta.url)(resolve(process.argv[4])) : undefined
const source = (path: string) => pathToFileURL(resolve(checkout, "packages/ui", path)).href
const { signal, Col, Rect, ScrollView }: typeof import("../../ui/src") = await import(source("src/index.ts"))
const { createScene }: typeof import("../../ui/src/host") = await import(source("src/host.ts"))
const { focusInput, manualFrames, noResources }: typeof import("../../ui/test/harness") = await import(source("test/harness.ts"))
const { AccessibilityTree } = await import(source("src/runtime/accessibility.ts"))

let treeMs = 0, bridgeMs = 0, publications = 0
const update = AccessibilityTree.prototype.update
AccessibilityTree.prototype.update = function (reread: boolean) {
  const start = performance.now(), bridge = bridgeMs
  update.call(this, reread)
  treeMs += performance.now() - start - (bridgeMs - bridge)
}

function measure(count: number) {
  const clock = manualFrames()
  const offset = signal(0), value = signal("a")
  const focus: FocusConnection[] = []
  let now = 0, latest: readonly AccessibilityNode[] = []
  const scene = createScene({
    ...noResources, viewport: () => ({ width: 800, height: count * 20, scale: 1 }), requestFrame: clock.requestFrame,
    connectInput: (interaction: SceneInteraction) => ({ ...focusInput(interaction), pointer: { reconcile() {}, dispose() {} } }),
    onAccessibility(nodes) {
      latest = nodes
      publications++
      const start = performance.now()
      addon?.setWindowAccessibility(1, nodes)
      bridgeMs += performance.now() - start
    },
    onError(error) { throw error },
  })
  try {
    scene.update(() => ScrollView({ height: count * 20, get offset() { return offset.get() }, children: [
      ...Array.from({ length: count }, (_, i) => Rect({
        height: 20,
        accessibility: () => i ? { role: "button", label: `Open document ${i}`, onPress() {} }
          : { role: "textbox", label: "Search", value: value.get(), onSetValue() {} },
        connect: (host: ViewHost) => {
          const connection = focus[i] = host.registerFocus({ setFocused() {} })
          return { dispose: () => connection.dispose() }
        },
      })),
      Col({ height: 100 }),
    ] }))
    clock.run(now)
    assert.equal(latest.length, count)
    const run = (name: string, change: (round: number) => void) => {
      const tree: number[] = [], bridge: number[] = []
      for (let round = -30; round < samples; round++) {
        treeMs = bridgeMs = publications = 0
        change(round)
        clock.run(now += 16)
        assert.equal(publications, 1, name)
        if (round >= 0) { tree.push(treeMs); bridge.push(bridgeMs) }
      }
      return { name, treeMs: +median(tree).toFixed(3), bridgeMs: addon && +median(bridge).toFixed(3) }
    }
    focus[0].focus()
    clock.run(now += 16)
    const results = [
      run("focused value", round => value.set(`text ${round}`)),
      run("focus moves", round => focus[1 + (round & 1)].focus()),
      run("scroll", round => offset.set(1 + (round & 1))),
    ]
    console.log(JSON.stringify({ nodes: count, results }))
  } finally { scene.dispose() }
}

for (const count of [50, 250, 1000, 4000]) measure(count)
