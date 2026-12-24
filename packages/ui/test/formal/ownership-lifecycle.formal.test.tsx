import { describe, expect, test } from "bun:test"
import { Col, Overlay, Rect, createOverlayAnchor, createSignal } from "../../src/index"
import { fallbackTheme } from "../../src/render/theme"
import { FineTree } from "../../src/runtime/fine-tree"
import { GeometryQueries } from "../../src/runtime/geometry"
import {
  MOUNTED,
  advanceHost,
  finishHostExitTrack,
  stepHostLifecycle,
  stepPublisherSlot,
  type HostLifecycleEvent,
  type HostLifecycleState,
  type PublisherSlotEvent,
} from "../../src/runtime/lifecycle"
import { createKeyedProjection, createRenderEffect, createTreeRoot, Observation, selectKey, signal } from "../../src/runtime/reactive"
import { EffectQueue } from "../../src/runtime/effects"
import { createScene } from "../../src/runtime/scene"
import { createHostNode, type ExitScope } from "../../src/runtime/tree-nodes"
import { createSpec } from "../../src/runtime/views"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"
import { modelCheck } from "./model-checker"

type Scope = "A" | "B" | "C"
const scopes: readonly Scope[] = ["A", "B", "C"]

describe("Stage 11 Ownership & Lifetime formal verification", () => {
  test("exhaustive BFS verifies FIFO claims and one cleanup per mount in the production host lifecycle", () => {
    const events: HostLifecycleEvent<Scope>[] = [{ type: "mount" }, { type: "dispose" }]
    for (const scope of scopes) {
      events.push({ type: "retain", scope }, { type: "release", scope, restore: false }, { type: "release", scope, restore: true })
    }
    const result = modelCheck<HostLifecycleState<Scope>, HostLifecycleEvent<Scope>, ReturnType<typeof stepHostLifecycle<Scope>>>({
      name: "HostLifecycle",
      initial: MOUNTED,
      key: s => s.kind === "retained" ? s.claims.join(",") : s.kind,
      step: stepHostLifecycle,
      events: () => events,
      invariants: [{
        name: "nonempty-ordered-set",
        fault: (s, e, result) => e.type === "retain" && s.kind === "retained" && s.claims.includes(e.scope)
          ? { ...result, state: { kind: "retained", claims: [...s.claims, e.scope] } } : undefined,
        check: s => s.kind !== "retained" || (s.claims.length > 0 && new Set(s.claims).size === s.claims.length),
      }],
      transitionInvariants: [
        {
          name: "only-mount-can-revive-detached-host",
          fault: (s, e) => s.kind === "detached" && e.type === "retain" ? { state: MOUNTED, effects: [] } : undefined,
          check: (s, e, { state: n, effects }) => s.kind !== "detached" || (e.type === "mount"
            ? n.kind === "mounted" && effects.length === 1 && effects[0] === "reattach"
            : n === s && !effects.length),
        },
        {
          name: "physical-effects-only-on-boundaries",
          fault: (s, e) => s.kind === "retained" && e.type === "release" && s.claims.includes(e.scope)
            ? { state: MOUNTED, effects: e.restore ? ["reverseExit"] : [] } : undefined,
          check: (s, e, { state: n, effects }) => {
            if (s.kind === "detached") return true
            if (e.type === "dispose") return n.kind === "detached" && effects.length === 1 && effects[0] === "cleanup"
            const claims = new Set(s.kind === "retained" ? s.claims : [])
            if (e.type === "retain") claims.add(e.scope)
            if (e.type === "release") claims.delete(e.scope)
            const expected = s.kind === "mounted" && claims.size ? "startExit"
              : s.kind === "retained" && !claims.size && e.type === "release" && e.restore ? "reverseExit" : undefined
            return effects.length === Number(Boolean(expected)) && effects[0] === expected && (claims.size > 0
              ? n.kind === "retained" && n.claims.join() === [...claims].join()
              : n.kind === "mounted")
          },
        },
      ],
      liveness: [{
        name: "finite-release-drains-retention",
        when: s => s.kind === "retained",
        goal: s => s.kind === "mounted",
        fair: (s, e) => s.kind === "retained" && e.type === "release" && !e.restore && s.claims.includes(e.scope),
        fault: (s, e) => e.type === "release" ? { state: s, effects: [] } : undefined,
      }],
    })
    // Empty, detached, and all nonempty ordered subsets of three scopes.
    expect(result.states).toBe(2 + 3 + 6 + 6)
    expect(result.controls).toHaveLength(4)
    expect(result.transitions).toBe(result.states * events.length)
  })

  test("exhaustive BFS verifies rejection of stale releases, resumes and competing installs in production publisher slots", () => {
    const events: PublisherSlotEvent<Scope>[] = []
    for (const publisher of scopes) {
      events.push({ type: "install", publisher }, { type: "resume", publisher }, { type: "release", publisher })
    }
    const result = modelCheck<Scope | undefined, PublisherSlotEvent<Scope>, ReturnType<typeof stepPublisherSlot<Scope>>>({
      name: "PublisherSlot",
      initial: undefined,
      key: current => current ?? "vacant",
      step: stepPublisherSlot,
      events: () => events,
      transitionInvariants: [{
        name: "only-the-current-generation-can-bind-or-retire-itself",
        fault: (current, e) => current && e.type === "release" && current !== e.publisher
          ? { state: undefined, effects: ["retire"] } : undefined,
        check: (current, { type, publisher }, { state: next, effects }) => {
          if (type === "resume") return current === next && effects.join() === (publisher !== current ? "retry" : "")
          if (type === "release") return current === publisher
            ? next === undefined && effects.join() === "retire"
            : next === current && !effects.length
          return next === (current ?? publisher) && (next === publisher
            ? !effects.length : effects.join() === "retire,retry")
        },
      }],
      liveness: [{
        name: "last-unsubscribe-vacates-slot",
        goal: current => current === undefined,
        fair: (current, e) => e.type === "release" && current === e.publisher,
        fault: (current, e) => e.type === "release" ? { state: current, effects: [] } : undefined,
      }],
    })
    expect(result.states).toBe(4)
    expect(result.controls).toHaveLength(2)
    expect(result.transitions).toBe(36)
  })

  test("a racing initial read leaves one subscription until the last observer clears", () => {
    for (const projection of [true, false]) for (const first of [0, 1]) {
      const value = signal(1)
      const observers = [new Observation(() => {}), new Observation(() => {})]
      let reads = 0
      const source = (): number => {
        if (++reads === 1) observers[1].run(read)
        return value.get()
      }
      const project = createKeyedProjection(source, (v, key: number) => v === key)
      function read() { return projection ? project(source, 1) : selectKey(source, 1) }
      expect(observers[0].run(read)).toBe(true)
      expect(reads).toBe(2)
      value.set(2)
      expect(reads).toBe(3)
      for (const observer of observers) expect(observer.run(read)).toBe(false)
      observers[first].clear()
      value.set(1)
      expect(reads).toBe(4)
      observers[1 - first].clear()
      value.set(2)
      expect(reads).toBe(4)
    }
  })

  test("only the final release reverses a track and cleanup clears every retained scope", () => {
    const node = createHostNode(createSpec("rect", {}))
    const a: ExitScope = { root: node, transitions: new Set([node]) }
    const b: ExitScope = { root: node, transitions: new Set([node]) }
    for (const scope of [a, a, b, b]) advanceHost(node, { type: "retain", scope })
    expect(node.exiting).toBe(a)
    finishHostExitTrack(node)
    expect([a.transitions.size, b.transitions.size]).toEqual([0, 0])
    expect(advanceHost(node, { type: "release", scope: a, restore: true })).toBeUndefined()
    expect(node.exiting).toBe(b)
    expect(advanceHost(node, { type: "release", scope: b, restore: true })).toBe("reverseExit")
    a.transitions.add(node)
    advanceHost(node, { type: "retain", scope: a })
    expect(advanceHost(node, { type: "dispose" })).toBe("cleanup")
    expect(node.exiting).toBeUndefined()
    expect(a.transitions.size).toBe(0)
    expect(advanceHost(node, { type: "dispose" })).toBeUndefined()
  })

  test("cleanupHostTree clears accessibilityObservation, owner, and layoutParent immediately on unmount", () => {
    const [show, setShow] = createSignal(true)
    const a11yLabel = signal("initial")
    let a11yWakes = 0
    let pending: ((now: number) => void) | undefined
    const tree = new FineTree()
    const resources = headlessResources()
    const scene = createScene({
      ...resources,
      presenter: {
        ...resources.presenter,
        render(frame) {
          return {
            orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
            drawCalls: frame.batches.length,
          }
        },
      },
      text: headlessText,
      theme: { get: () => fallbackTheme },
      viewTree: tree,
      viewport: () => ({ width: 200, height: 100, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput(interaction) {
        return new HeadlessInput(interaction, () => ({ width: 200, height: 100, scale: 1 }), headlessText, () => {})
      },
      onAccessibility() { a11yWakes++ },
      onError(error) { throw error },
    })

    const flush = (t: number) => {
      const cb = pending
      pending = undefined
      cb?.(t)
    }

    scene.update(() =>
      Col({
        width: 200,
        height: 100,
        children: [
          () => show()
            ? Rect({
                width: 40,
                height: 20,
                accessibility: () => ({ role: "button", label: a11yLabel.get() }),
              })
            : null,
        ],
      }),
    )
    flush(0)
    const col = tree.root.children[0]
    if (col.kind !== "host") throw new Error("expected col")
    const rect = col.children[0]
    if (rect.kind !== "host") throw new Error("expected rect")
    expect(rect.owner).toBe(col)
    expect(rect.accessibilityObservation).toBeDefined()

    // Unmount rect synchronously (before next frame runs AccessibilityTree.update).
    setShow(false)
    expect(rect.accessibilityObservation).toBeUndefined()
    expect(rect.owner).toBeUndefined()
    expect(rect.layoutParent).toBeUndefined()

    // Flush the unmount frame, then mutate the signal previously read by the unmounted node's a11y callback.
    flush(16)
    const wakesAfterUnmount = a11yWakes
    pending = undefined
    a11yLabel.set("zombie-write")
    // Must not schedule a frame or wake AccessibilityTree.
    expect(pending).toBeUndefined()
    expect(a11yWakes).toBe(wakesAfterUnmount)
    scene.dispose()
  })

  test("cleanupOverlay releases exitScope claims on descendant hosts", () => {
    const [open, setOpen] = createSignal(true)
    const anchor = createOverlayAnchor()
    const tree = new FineTree()
    tree.mount(() =>
      Col({
        width: 200,
        height: 100,
        children: [
          Rect({ width: 40, height: 20, anchorRef: anchor }),
          Overlay({
            get open() { return open() },
            placement: { kind: "anchor", anchor },
            width: 40,
            children: Rect({
              width: 40,
              height: 20,
              transition: { exit: { opacity: 0 }, animation: { durationMs: 200 } },
            }),
          }),
        ],
      }),
    )
    const [overlay] = tree.overlays
    expect(overlay).toBeDefined()
    const innerRect = overlay.root.children[0]
    setOpen(false)
    expect(overlay.exiting).toBeDefined()
    expect(innerRect.exiting).toBe(overlay.exiting)

    tree.cleanupOverlay(overlay)
    expect(overlay.exiting).toBeUndefined()
    expect(innerRect.exiting).toBeUndefined()
    tree.dispose()
  })

  test("GeometryQueries.publish preserves re-entrant bind/release triggered synchronously during publish", () => {
    let wakes = 0
    const queries = new GeometryQueries(() => { wakes++ })
    const anchorA = createOverlayAnchor()
    const anchorB = createOverlayAnchor()
    const outA = signal<import("../../src/runtime/geometry").ViewGeometry | undefined>(undefined)
    const outB = signal<import("../../src/runtime/geometry").ViewGeometry | undefined>(undefined)

    const queue = new EffectQueue(() => {})
    let boundB = false
    createTreeRoot(queue, () => {
      // Runs synchronously inside batch() during queries.publish()!
      createRenderEffect(() => {
        if (outA.get() && !boundB) {
          boundB = true
          queries.bind(outB, anchorB, undefined)
        }
      })
    })

    const prepare = (req: import("../../src/runtime/geometry").GeometryRequest) => {
      if (req.anchor === anchorA) return () => ({ width: 10, height: 10, matrix: [1, 0, 0, 1, 1, 2] as const })
      if (req.anchor === anchorB) return () => ({ width: 20, height: 20, matrix: [1, 0, 0, 1, 3, 4] as const })
      return undefined
    }

    queries.bind(outA, anchorA, undefined)
    queries.publish(prepare)
    expect(boundB).toBe(true)
    expect(outA.get()?.frame).toEqual({ x: 1, y: 2, width: 10, height: 10 })
    // outB was bound synchronously during publish(outA) — its delivery MUST survive rather than be cleared!
    expect(queries.hasWork).toBe(true)
    queries.publish(prepare)
    expect(outB.get()?.frame).toEqual({ x: 3, y: 4, width: 20, height: 20 })
    expect(wakes).toBeGreaterThan(0)
  })
})
