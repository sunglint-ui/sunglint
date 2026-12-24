import { describe, expect, test } from "bun:test"
import { Col, Grid, Layout, Overlay, Rect, Text, createEffect, createOverlayAnchor, createSignal, defineLayoutProtocol, rawColor } from "../../src/index"
import { AnimationSampler, createAnimatedValue, spring } from "../../src/render/animation"
import { colorTransitionOf, resolveLayoutTransition, resolveTransition } from "../../src/runtime/transition"
import { EffectQueue } from "../../src/runtime/effects"
import { fallbackTheme } from "../../src/render/theme"
import { setHostProp } from "../../src/runtime/host-props"
import { FineTree } from "../../src/runtime/fine-tree"
import { ViewAnimation } from "../../src/runtime/presentation"
import {
  Observation,
  batch,
  createKeyedProjection,
  createTreeRoot,
  selectKey,
  signal,
} from "../../src/runtime/reactive"
import { createScene } from "../../src/runtime/scene"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"

function makeTestScene(opts?: {
  width?: number
  height?: number
  partialRedraw?: boolean
  maxDamageRects?: number
  damageStage?: "paint" | "output"
}) {
  const width = opts?.width ?? 200
  const height = opts?.height ?? 200
  let pending: ((now: number) => void) | undefined
  let lastFrame: { dirtyRect?: { x: number; y: number; width: number; height: number }; dirtyRects?: readonly unknown[] } | undefined
  let renders = 0
  const tree = new FineTree()
  const resources = headlessResources()
  const scene = createScene({
    ...resources,
    presenter: {
      ...resources.presenter,
      partialRedraw: opts?.partialRedraw,
      maxDamageRects: opts?.maxDamageRects,
      damageStage: opts?.damageStage,
      render(frame) {
        renders++
        lastFrame = { dirtyRect: frame.dirtyRect, dirtyRects: frame.dirtyRects }
        return {
          orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
          drawCalls: frame.batches.length,
        }
      },
    },
    text: headlessText,
    theme: { get: () => fallbackTheme },
    viewTree: tree,
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput(interaction) {
      return new HeadlessInput(interaction, () => ({ width, height, scale: 1 }), headlessText, () => {})
    },
    onError(error) { throw error },
  })
  const flush = (now: number) => {
    const cb = pending
    pending = undefined
    cb?.(now)
  }
  return { scene, tree, flush, get renders() { return renders }, get lastFrame() { return lastFrame } }
}

describe("Stage 10 closed invariants & formal regressions", () => {
  test("Stage 7 invariant: disposing last reader during ensureCurrent(refresh) never resurrects a dead KeyedPublisher or evicts a live one", () => {
    let snapshotReads = 0
    const s = signal({ a: 1, b: 10 })
    const proj = createKeyedProjection(
      (src: typeof s) => {
        snapshotReads++
        return src.get()
      },
      (v, k: "a" | "b") => v[k],
    )

    let armed = false
    let disposeTree!: () => void
    const queue = new EffectQueue(() => {
      if (armed) {
        armed = false
        disposeTree()
      }
    })

    createTreeRoot(queue, dispose => {
      disposeTree = dispose
      createEffect(() => {
        proj(s, "a")
      })
    })
    queue.flush()

    let r2Wakes = 0
    const r2 = new Observation(() => { r2Wakes++ })
    armed = true
    batch(() => {
      s.set({ a: 2, b: 10 })
      expect(r2.run(() => proj(s, "b"))).toBe(10)
    })

    // Failure A regression: r2 must be subscribed to a LIVE publisher and wake on subsequent b changes.
    s.set({ a: 2, b: 20 })
    expect(r2Wakes).toBe(1)
    expect(r2.run(() => proj(s, "b"))).toBe(20)

    // Failure B regression: releasing r2 must not evict another live reader r3 or duplicate publishers.
    let r3Wakes = 0
    const r3 = new Observation(() => { r3Wakes++ })
    expect(r3.run(() => proj(s, "b"))).toBe(20)
    r2.clear()
    const readsBefore = snapshotReads
    s.set({ a: 2, b: 30 })
    expect(r3Wakes).toBe(1)
    expect(snapshotReads - readsBefore).toBe(1)
    r3.clear()

    // Same invariant for selectKey.
    const sel = signal(1)
    const source = () => sel.get()
    let selArmed = false
    let disposeSel!: () => void
    const selQueue = new EffectQueue(() => {
      if (selArmed) {
        selArmed = false
        disposeSel()
      }
    })
    createTreeRoot(selQueue, dispose => {
      disposeSel = dispose
      createEffect(() => {
        selectKey(source, 1)
      })
    })
    selQueue.flush()

    let selR2Wakes = 0
    const selR2 = new Observation(() => { selR2Wakes++ })
    selArmed = true
    batch(() => {
      sel.set(2)
      expect(selR2.run(() => selectKey(source, 3))).toBe(false)
    })
    sel.set(3)
    expect(selR2Wakes).toBe(1)
    expect(selR2.run(() => selectKey(source, 3))).toBe(true)
    selR2.clear()
  })

  test("Stage 7 invariant: updateAll never overwrites source.version backwards on re-entrancy or spuriously wakes a newly-added failing key", () => {
    let projectBCount = 0
    const s = signal<Record<string, number>>({ a: 1, b: 10 })
    const proj = createKeyedProjection(
      (src: typeof s) => src.get(),
      (v, k: string) => {
        if (k === "b") projectBCount++
        if (k === "missing") throw new Error("missing key")
        return v[k]
      },
    )

    let reenter = false
    let rFailWakes = 0
    const rFail = new Observation(() => { rFailWakes++ })
    const r3 = new Observation(() => {})
    const queue = new EffectQueue(() => {
      if (!reenter) return
      reenter = false
      s.set({ a: 3, b: 10 })
      r3.run(() => proj(s, "a"))
      try { rFail.run(() => proj(s, "missing")) } catch {}
    })
    const rB = new Observation(() => {})
    createTreeRoot(queue, () => {
      createEffect(() => { proj(s, "a") })
    })
    rB.run(() => proj(s, "b"))
    queue.flush()

    reenter = true
    s.set({ a: 2, b: 20 })
    expect(rFailWakes).toBe(0)

    const beforeR4 = projectBCount
    const r4 = new Observation(() => {})
    expect(r4.run(() => proj(s, "b"))).toBe(10)
    expect(projectBCount).toBe(beforeR4) // cached at revision 2 — no backwards overwrite
    rB.clear()
    r3.clear()
    r4.clear()
    rFail.clear()
  })

  test("Stage 5 invariant: removing a reactive mapper reuses cached displayed snapshot and never calls retired prevMap on torn-down signals", () => {
    const source = signal(10)
    const factor = signal<number | undefined>(2)
    const anim = new ViewAnimation(
      { translateX: { source, map: v => v * factor.get()! } },
      undefined,
      { durationMs: 200 },
      undefined,
      () => {},
      new AnimationSampler(),
    )
    anim.advance(0)
    expect(anim.value("translateX")).toBe(20)

    // Tear down factor to undefined in the same tick as switching to an unmapped target.
    factor.set(undefined)
    anim.configure({ translateX: 50 }, undefined, { durationMs: 200 }, undefined)
    expect(() => anim.advance(0)).not.toThrow()
    expect(anim.value("translateX")).toBe(20)
    anim.advance(100)
    expect(anim.value("translateX")).toBeGreaterThan(20)
    expect(anim.value("translateX")).toBeLessThan(50)
    anim.advance(200)
    expect(anim.value("translateX")).toBe(50)
    anim.dispose()
  })

  test("Stage 5 invariant: promoteFromIdle forwards when node.transition already exists (e.g. exit transition)", () => {
    const { scene, tree, flush } = makeTestScene()
    scene.update(() =>
      Rect({
        width: 24,
        height: 16,
        transition: { exit: { opacity: 0 }, opacity: { durationMs: 200 } },
        style: { fill: rawColor("#ffffff") },
      }),
    )
    flush(0)
    const rect = tree.root.children[0]
    expect(rect.kind).toBe("host")
    if (rect.kind !== "host") throw new Error("expected host")
    expect(rect.transition).toBeDefined()

    setHostProp(rect, "opacity", 0.2, tree)
    flush(100)
    // First sample at t=100 starts the 200ms animation from identity 1 -> 0.2 (must not snap to 0.2).
    expect(rect.transition!.opacity).toBeCloseTo(1, 5)
    flush(200)
    expect(rect.transition!.opacity).toBeGreaterThan(0.25)
    expect(rect.transition!.opacity).toBeLessThan(0.95)
    flush(300)
    expect(rect.transition!.opacity).toBeCloseTo(0.2, 5)
    scene.dispose()
  })

  test("Stage 5 invariant: empty opacity group avoids full damage; 2D ancestor of 3D child crossing 1->0.9 marks full damage", () => {
    const emptyAlpha = signal(0.8)
    const siblingFill = signal(rawColor("#ff0000"))
    const s1 = makeTestScene({ partialRedraw: true, damageStage: "paint", width: 300, height: 300 })
    s1.scene.update(() =>
      Col({
        width: 300,
        height: 300,
        children: [
          Col({ width: 100, height: 100, opacity: emptyAlpha }),
          Rect({ width: 20, height: 20, style: { fill: siblingFill } }),
        ],
      }),
    )
    s1.flush(0)
    batch(() => {
      emptyAlpha.set(0.4)
      siblingFill.set(rawColor("#00ff00"))
    })
    s1.flush(16)
    // Empty opacity container must NOT trigger damage.markFull() and destroy sibling's sparse dirtyRect.
    expect(s1.lastFrame?.dirtyRect).toEqual({ x: 0, y: 100, width: 20, height: 20 })
    s1.scene.dispose()

    const alpha3d = signal(1)
    const s2 = makeTestScene({ partialRedraw: true, damageStage: "paint", width: 300, height: 300 })
    s2.scene.update(() =>
      Col({
        width: 100,
        height: 100,
        opacity: alpha3d,
        children: [
          Rect({ width: 100, height: 100, transform: { rotateY: 0.8, perspective: 300 }, style: { fill: rawColor("#ffffff") } }),
        ],
      }),
    )
    s2.flush(0)
    alpha3d.set(0.9)
    s2.flush(16)
    // Crossing 1 -> 0.9 clips the 3D-projected descendant outside [0,0,100,100], so full redraw is required.
    expect(s2.lastFrame?.dirtyRect).toBeUndefined()
    s2.scene.dispose()
  })

  test("Stage 6 invariant: custom Layout with publish/onLayout runs full pass on LayoutChange.content", () => {
    let publishCount = 0
    let onLayoutCount = 0
    const proto = defineLayoutProtocol({
      measure(width, children) {
        const boxes: { measured: ReturnType<typeof children[number]["measure"]>; y: number }[] = []
        let y = 0
        for (const child of children) {
          const measured = child.measure(width)
          boxes.push({ measured, y })
          y += measured.height
        }
        return {
          height: y,
          place(_placement, placeChild) {
            for (const box of boxes) placeChild(box.measured, { x: 0, y: box.y })
            return { total: y }
          },
        }
      },
      publish() {
        publishCount++
      },
    })

    const { scene, tree, flush } = makeTestScene()
    scene.update(() =>
      Layout({
        layout: proto,
        onLayout() { onLayoutCount++ },
        children: [
          Text({ text: "abc", width: 100 }),
        ],
      }),
    )
    flush(0)
    expect(publishCount).toBe(1)
    expect(onLayoutCount).toBe(1)

    const layoutNode = tree.root.children[0]
    if (layoutNode.kind !== "host") throw new Error("expected layout host")
    const textNode = layoutNode.children[0]
    if (textNode.kind !== "host") throw new Error("expected text host")

    // Identical width & height text content change (LayoutChange.content) must NOT bypass publish/onLayout.
    setHostProp(textNode, "text", "def", tree)
    flush(16)
    expect(publishCount).toBe(2)
    expect(onLayoutCount).toBe(2)
    scene.dispose()
  })

  test("Stage 8 invariant: second syncOverlays pass preserves pass-1 hidden overlays and onDismiss('anchor-hidden')", () => {
    const [showA1, setShowA1] = createSignal(true)
    const shiftA2 = signal(0)
    const a1 = createOverlayAnchor()
    const a2 = createOverlayAnchor()
    const dismissed: string[] = []

    const { scene, flush } = makeTestScene({ width: 300, height: 200 })
    scene.update(() =>
      Col({
        width: 300,
        height: 200,
        children: [
          () => showA1() ? Rect({ width: 40, height: 20, anchorRef: a1, style: { fill: rawColor("#fff") } }) : null,
          Rect({ width: 40, height: shiftA2, style: { fill: rawColor("#111") } }),
          Rect({
            width: 40,
            height: 20,
            anchorRef: a2,
            layoutTransition: { durationMs: 200 },
            style: { fill: rawColor("#0f0") },
          }),
          Overlay({
            open: true,
            placement: { kind: "anchor", anchor: a1 },
            width: 30,
            onDismiss(reason) { dismissed.push(`O1:${reason}`) },
            children: Rect({ width: 30, height: 20, style: { fill: rawColor("#f00") } }),
          }),
          Overlay({
            open: true,
            placement: { kind: "anchor", anchor: a2 },
            width: 30,
            onDismiss(reason) { dismissed.push(`O2:${reason}`) },
            children: Rect({ width: 30, height: 20, style: { fill: rawColor("#00f") } }),
          }),
        ],
      }),
    )
    flush(0)
    expect(dismissed).toEqual([])

    // Same batch: unmount a1 (hides O1 in pass 1) AND shift a2 (commitFlip triggers pass 2 for O2).
    batch(() => {
      setShowA1(false)
      shiftA2.set(30)
    })
    flush(16)
    expect(dismissed).toEqual(["O1:anchor-hidden"])
    scene.dispose()
  })

  test("Stage 8 invariant: opaque placement overlay re-evaluates on dirtyPlacements", () => {
    const cellWidth = signal(14)
    const anchor = createOverlayAnchor()
    let positionCalls = 0
    const { scene, flush } = makeTestScene({ width: 200, height: 200 })
    scene.update(() =>
      Col({
        width: 200,
        height: 200,
        children: [
          Grid({
            columns: [20, 20],
            rows: [20],
            children: [
              Rect({ width: 10, height: 10, anchorRef: anchor, style: { fill: rawColor("#fff") } }),
              Rect({ width: cellWidth, height: 10, style: { fill: rawColor("#0ff") } }),
            ],
          }),
          Overlay({
            open: true,
            width: 20,
            placement: {
              kind: "anchor",
              anchor,
              position() {
                positionCalls++
                return { x: cellWidth.get(), y: 30 }
              },
            },
            children: Rect({ width: 20, height: 20, style: { fill: rawColor("#f0f") } }),
          }),
        ],
      }),
    )
    flush(0)
    const afterMount = positionCalls
    cellWidth.set(10) // handled by direct dirtyPlacements inside fixed Grid
    flush(16)
    expect(positionCalls).toBeGreaterThan(afterMount)
    scene.dispose()
  })

  test("Animation invariant: top-level hitstopMs is preserved across animateTo, timed tracks, transitions, and FLIP", () => {
    const sampler = new AnimationSampler()
    const timed = createAnimatedValue(0)
    timed.animateTo(100, { hitstopMs: 50, durationMs: 100, easing: "linear" })
    expect(sampler.sample(timed, 0).value).toBe(0)
    // During hitstop window [0, 50): value remains locked at origin with zero velocity.
    const held = sampler.sample(timed, 40)
    expect(held.value).toBe(0)
    expect(held.velocity).toBe(0)
    // At hitstop end t=50: motion begins from 0 (must not jump to 50).
    expect(sampler.sample(timed, 50).value).toBe(0)
    // Mid-motion at t=100 (50ms after hitstop): halfway to target.
    expect(sampler.sample(timed, 100).value).toBeCloseTo(50, 5)
    // Complete at t=150 (hitstopMs + durationMs).
    const done = sampler.sample(timed, 150)
    expect(done.value).toBe(100)
    expect(done.done).toBe(true)

    // Spring hitstopMs via spring() helper and direct AnimationOptions must match.
    const sp = createAnimatedValue(0)
    sp.animateTo(100, spring({ responseMs: 200, dampingRatio: 0.9, hitstopMs: 40 }))
    expect(sampler.sample(sp, 0).value).toBe(0)
    expect(sampler.sample(sp, 35).value).toBe(0)
    expect(sampler.sample(sp, 35).velocity).toBe(0)
    expect(sampler.sample(sp, 100).value).toBeGreaterThan(0)

    // Transition and layoutTransition shorthands recognize hitstopMs as AnimationOptions.
    const tr = resolveTransition({ hitstopMs: 30, durationMs: 120 })
    expect(tr.transform).toEqual({ hitstopMs: 30, durationMs: 120 })
    expect(resolveTransition({ hitstopMs: 30 }).transform).toEqual({ hitstopMs: 30 })
    expect(colorTransitionOf({ hitstopMs: 30 })).toEqual({ hitstopMs: 30 })
    const flip = resolveLayoutTransition({ hitstopMs: 30 }, undefined)
    expect(flip?.animation).toEqual({ hitstopMs: 30 })
  })
})
