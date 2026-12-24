/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { Col, RouteView, Text, createRouter } from "@sunglint/ui"
import { FineTree, createScene, type ScenePresenter } from "@sunglint/ui/host"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"

test("a router swaps pages on programmatic and history-driven path changes", () => {
  const tree = new FineTree()
  let pending: ((now: number) => void) | undefined
  const presenter: ScenePresenter = { render: f => ({ drawCalls: f.batches.length, quadInstances: 1, glyphInstances: 0, textureUploads: 0 }), dispose() {} }
  const scene = createScene({
    ...headlessResources(), viewTree: tree, presenter, text: headlessText, viewport: () => ({ width: 400, height: 300, scale: 1 }),
    requestFrame(cb) { pending = cb; return () => { pending = undefined } },
    connectInput: interaction => new HeadlessInput(interaction, () => {}),
    onError(error) { throw error },
  })
  const router = createRouter<string>({ initial: "/a", routes: { "/a": () => <Text text="A" />, "/b": () => <Text text="B" />, "/c": () => <Text text="C" /> } })
  let hash = "/a"
  let listener = () => {}
  router.connect({ read: () => hash, write: (p) => { hash = p }, listen: l => { listener = l; return () => {} } })
  tree.mount(() => <Col><RouteView router={router} /></Col>)
  const texts = () => {
    const out: string[] = []
    const walk = (n: any) => { if (n.spec?.props?.text) out.push(n.spec.props.text); for (const c of n.layoutChildren ?? []) walk(c) }
    walk(tree.root)
    return out
  }
  let now = 0
  const tick = () => { const cb = pending; pending = undefined; now += 16; cb?.(now) }
  tick()
  expect(texts()).toEqual(["A"])
  router.navigate("/b"); tick()
  expect(texts()).toEqual(["B"])
  hash = "/c"; listener(); tick()
  expect(texts()).toEqual(["C"])
  hash = "/a"; listener(); tick()
  expect(texts()).toEqual(["A"])
  hash = "/b"; listener(); tick()
  expect(texts()).toEqual(["B"])
  scene.dispose()
})
