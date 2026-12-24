/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import {
  Col, For, Index, Match, Overlay, Rect, Row, Show, Switch, Text, createSignal, onCleanup,
  type Child,
} from "@sunglint/ui"
import type { HostNode } from "@sunglint/ui/host"
import { mountScene, random } from "./harness"

test("every mounted card has exactly one live owner across mixed branches, lists and overlays", () => {
  for (let seed = 1; seed <= 25; seed++) {
    const next = random(seed)
    const int = (n: number) => Math.floor(next() * n)
    let componentMounts = 0
    const owners = new Set<string>()
    const [textVal, setTextVal] = createSignal("hello")
    const [showCond, setShowCond] = createSignal(true)
    const [branchIdx, setBranchIdx] = createSignal(0)
    const [items, setItems] = createSignal([1, 2, 3])
    const [primitiveItems, setPrimitiveItems] = createSignal(["a", "b"])
    const [dynamicSpread, setDynamicSpread] = createSignal<Record<string, unknown>>({ width: 40, cursor: "pointer" })
    const [overlayOpen, setOverlayOpen] = createSignal(false)

    function Card(props: { label: string }): Child {
      const id = `card-${++componentMounts}`
      owners.add(id)
      onCleanup(() => { expect(owners.delete(id)).toBe(true) })
      return <Rect id={id} width={30} height={14}><Text text={props.label} /></Rect>
    }

    const mounted = mountScene(() => {
      const card = <Card label={textVal()} />
      return (
        <Col width={300}>
          {card}
          <Rect {...dynamicSpread()} height={16} />
          <Show
            when={showCond()}
            fallback={<Card label="fallback" />}
            transition={{ enter: { opacity: 0 }, exit: { opacity: 0 }, animation: { durationMs: 40 } }}
          >
            {v => <Card label={String(v())} />}
          </Show>
          <Switch fallback={<Card label="sw-fb" />}>
            <Match when={branchIdx() === 0}><Card label="m0" /></Match>
            <Match when={branchIdx() === 1}><Card label="m1" /></Match>
          </Switch>
          <For each={items()} itemKey={v => v}>
            {(item, index) => <Row key={item}><Card label={`${item}:${index()}`} /></Row>}
          </For>
          <Index each={primitiveItems()}>
            {(item) => <Card label={item()} />}
          </Index>
          <Overlay open={overlayOpen()} placement="center" onDismiss={() => setOverlayOpen(false)}>
            <Card label="overlay-body" />
          </Overlay>
        </Col>
      )
    })

    const checkOwners = () => {
      const visible: string[] = []
      function visit(node: HostNode): void {
        const id = node.spec.props.id
        if (typeof id === "string" && id.startsWith("card-")) visible.push(id)
        for (const child of node.children) visit(child)
      }
      visit(mounted.tree.root)
      for (const overlay of mounted.tree.overlays) visit(overlay.root)
      expect(visible.sort()).toEqual([...owners].sort())
    }
    try {
      mounted.tick()
      const mountsAfterInit = componentMounts
      // Bug 2.1: Setup-once component never re-runs when fine-grained text/spread signals change.
      setTextVal(`updated-${seed}`)
      setDynamicSpread({ height: 22 })
      mounted.tick()
      expect(componentMounts).toBe(mountsAfterInit)

      // Bugs 2.2-2.5: random control-flow flips, Show transition reversal, Overlay toggle, ExitScope settlement.
      for (let step = 0; step < 8; step++) {
        setShowCond(v => !v)
        setBranchIdx(int(3))
        setItems(prev => next() < 0.5 ? [step + 10, ...prev.slice(0, 2)] : prev.slice().reverse())
        setPrimitiveItems(prev => prev.length > 1 && next() < 0.4 ? ["only"] : ["x", `y-${step}`, "z"])
        setOverlayOpen(v => !v)
        mounted.tick(16)
        checkOwners()
      }
      setOverlayOpen(false)
      setShowCond(false)
      for (let f = 0; f < 6; f++) mounted.tick(16)
      checkOwners()
    } finally {
      mounted.dispose()
    }
    expect(owners.size).toBe(0)
  }

})
