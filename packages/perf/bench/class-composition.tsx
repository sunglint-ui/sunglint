/** @jsxImportSource @sunglint/ui */
import { Col, createSignal, type Child, type ClassValue } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { cn, cva, resolveClassProps } from "@sunglint/tailwind"

// CPU only. Separate setup from signal propagation, and keep the resolved properties observable.
const count = 512
const frames = 32
const recipe = cva("p-2 rounded-md border border-border text-xs font-medium", {
  variants: { active: { true: "bg-accent text-on-accent", false: "bg-s1 text-text" } },
})
const patch = cn("border-2", "px-3", "text-sm")
const mount = (view: (active: () => boolean) => Child, dynamic: boolean) => {
  const tree = new FineTree()
  const [active, setActive] = createSignal(false)
  const start = performance.now()
  tree.mount(() => Array.from({ length: count }, () => view(active)))
  const mounted = performance.now()
  if (dynamic) for (let i = 0; i < frames; i++) setActive(i % 2 === 0)
  const updated = performance.now()
  for (const node of tree.root.children) {
    const props = node.spec.props as { style?: { fill?: string } }
    if (props.style?.fill !== "s1") throw new Error("Class update did not return to the initial state")
  }
  tree.dispose()
  return [mounted - start, (updated - mounted) / frames]
}

function compose(depth: number, iterations: number) {
  const base = recipe({ active: true })
  const start = performance.now()
  let checksum = 0
  for (let i = 0; i < iterations; i++) {
    let value: ClassValue = base
    for (let j = 0; j < depth; j++) value = cn(value, patch)
    checksum += (resolveClassProps(value).padding as { left: number }).left
  }
  if (checksum !== 12 * iterations) throw new Error("Class composition lost an edge")
  return (performance.now() - start) * 1000 / iterations
}

function sample() {
  const [staticMount] = mount(() => <Col class="py-2 px-3 rounded-md border-2 border-border bg-s1" />, false)
  const [staticCnMount] = mount(() => <Col class={cn("py-2 px-3 rounded-md", cn("border-2 border-border", "bg-s1"))} />, false)
  const [dynamicMount, update] = mount(active => <Col class={cn(recipe({ active: active() }), patch)} />, true)
  return { staticMount, staticCnMount, dynamicMount, update, compose4: compose(4, 2000), compose64: compose(64, 200) }
}

for (let i = 0; i < 3; i++) sample()
const samples = Array.from({ length: 9 }, sample)
console.log(`Median of 9 rounds, ${count} nodes, ${frames} updates. Mount/update in ms, composition in µs.`)
for (const key of Object.keys(samples[0]) as (keyof ReturnType<typeof sample>)[]) {
  console.log(key, samples.map(row => row[key]).sort((a, b) => a - b)[4].toFixed(3))
}
