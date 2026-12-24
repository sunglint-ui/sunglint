import { describe, expect, test } from "bun:test"
import {
  Col, For, Overlay, Paragraph, Rect, Row, ScrollView, Show, Text, createOverlayAnchor, createScrollController, onCleanup, rawColor,
} from "../../src/index"
import { box, observePresenter, ObservationError } from "./engine-presenter"
import { fallbackTheme, type Theme } from "../../src/render/theme"
import type { AccessibilityNode } from "../../src/runtime/accessibility"
import { FineTree } from "../../src/runtime/fine-tree"
import { signal } from "../../src/runtime/reactive"
import { createScene } from "../../src/runtime/scene"
import type { SceneInteraction } from "../../src/input/interaction"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"
import { shrinkTrace } from "./laws"
import {
  generateHistory, initialAppState, mixedHistory, palette, reduceInput, reentrantWidths, themes,
  type CardModel, type EngineEvent, type LogicalAppState,
} from "./engine-fixture"
import { expectedFrames, ReferenceEngine, type Box, type FrameMark, type Point, type Snapshot } from "./reference-engine"

const appThemes: Theme[] = themes.map(colors => ({ ...fallbackTheme, colors: { ...fallbackTheme.colors, ...colors } }))

function mountHarness(initial: LogicalAppState, layered: boolean) {
  let vpWidth = initial.viewportWidth
  let vpHeight = initial.viewportHeight
  let vpScale: 1 | 2 = initial.scale
  let nextWidth: number | undefined
  const trace: FrameMark[] = []
  let pending: ((now: number) => void) | undefined
  let input!: HeadlessInput
  let capturedInteraction!: SceneInteraction
  const gpu = observePresenter(layered, trace)
  let intermediate: ReturnType<typeof gpu.observe> | undefined
  let lastA11y: readonly AccessibilityNode[] = []
  const clicks: string[] = []
  let hover: string | undefined
  function trackHover(id: string) {
    const leave = () => { if (hover === id) hover = undefined }
    onCleanup(leave)
    return { onPointerEnter() { hover = id }, onPointerLeave: leave }
  }

  const themeSig = signal<Theme>(appThemes[Number(initial.dark)])
  const vpWidthSig = signal(initial.viewportWidth)
  const vpHeightSig = signal(initial.viewportHeight)
  const sidebarWidth = signal(initial.sidebarWidth)
  const cardsSig = signal<readonly CardModel[]>(initial.cards)
  const caption = signal(initial.caption)
  const highlighted = signal(initial.highlighted)
  const overlay = signal(initial.overlay)
  const scrollCtrl = createScrollController()
  const anchor = createOverlayAnchor()

  const tree = new FineTree()
  const { imageTextures } = headlessResources()
  const scene = createScene({
    imageTextures, fitOverlaySurface: layered,
    presenter: gpu.presenter,
    lineTextures: gpu.lineTextures,
    text: headlessText,
    theme: themeSig,
    viewTree: tree,
    viewport: () => ({ width: vpWidth, height: vpHeight, scale: vpScale }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput(interaction) {
      capturedInteraction = interaction
      input = new HeadlessInput(interaction, () => ({ width: vpWidth, height: vpHeight, scale: vpScale }), headlessText, () => {})
      return input
    },
    onAccessibility(nodes) {
      lastA11y = nodes
    },
    onFrame() {
      trace.push("commit")
      if (nextWidth !== undefined) {
        intermediate = gpu.observe()
        sidebarWidth.set(nextWidth)
        nextWidth = undefined
        scene.requestFrame()
      }
    },
    onError(error) { throw error },
  })

  const cardView = (key: number, read: () => CardModel) => {
    const handlers = read().clickable ? trackHover(`card-${key}`) : {}
    return <Rect
      id={`card-${key}`}
      {...handlers}
      height={read().height}
      opacity={read().opacity}
      visibility={read().hidden ? "hidden" : "visible"}
      tabIndex={read().clickable ? 0 : undefined}
      style={{ fill: rawColor(read().fill), radius: 4, border: read().border ? { width: 1, color: "border" } : undefined }}
      accessibility={read().clickable
        ? { role: "button", label: `Card ${key}` }
        : { role: "text", label: `Static ${key}` }}
      onClick={read().clickable ? () => clicks.push(`card-${key}`) : undefined}
    />
  }

  // Bind cleanup to the mounted button, outside any reactive JSX spread.
  function Action(props: {
    id: string; label: string; height: number; width?: number; fill: "accent" | "text" | "border"
    anchor?: typeof anchor; radius?: number; border?: boolean
  }) {
    const handlers = trackHover(props.id)
    return <Rect id={props.id} {...handlers} anchorRef={props.anchor} width={props.width} height={props.height} tabIndex={0}
      style={{ fill: props.fill, radius: props.radius, border: props.border ? { width: 1, color: "border" } : undefined }}
      accessibility={{ role: "button", label: props.label }} onClick={() => clicks.push(props.id)} />
  }

  scene.update(() => (
    <Row width={vpWidthSig.get()} height={vpHeightSig.get()} gap={6} padding={6} style={{ fill: "background" }}>
      <Col width={sidebarWidth} gap={6}>
        <Action id="sidebar-btn" label="Sidebar Action" height={28} fill="accent" anchor={anchor} radius={4} />
        <Show when={caption.get().accent !== undefined}
          fallback={<Text color="text" maxLines={caption.get().lines}>{caption.get().text}</Text>}>
          {() => <Paragraph selectable={false} color="text" maxLines={caption.get().lines} runs={[
            { text: caption.get().text },
            { text: caption.get().accent ?? "", color: "accent", underline: true },
          ]} />}
        </Show>
      </Col>
      <ScrollView grow={1} height={vpHeightSig.get() - 12} controller={scrollCtrl} padding={4}>
        <Col gap={4}>
          <For each={cardsSig.get().map(card => card.key)}>
            {(key, index) => cardView(key, () => cardsSig.get()[index()])}
          </For>
        </Col>
      </ScrollView>
      <Show when={overlay.get() !== "closed"}>
        {() => (
          <Overlay
            open={true}
            placement={{ kind: "anchor", anchor, side: "bottom", align: "start" }}
            modal={overlay.get() === "modal" || overlay.get() === "nested"}
            width={120}
          >
            <Col>
              <Action id="overlay-btn" label="Overlay Action" width={120} height={36} radius={6} border
                fill={highlighted.get() ? "text" : "accent"} />
              <Action id="more-btn" label="More" width={120} height={24} fill="border" />
              <Text color="text" accessibility={false}>Panel</Text>
              <Show when={overlay.get() === "nested"}>
                {() => <Overlay open modal width={96} placement={{ kind: "absolute", x: 72, y: 62 }}>
                  <Action id="dialog-btn" label="Confirm" width={96} height={38} fill="text" />
                </Overlay>}
              </Show>
            </Col>
          </Overlay>
        )}
      </Show>
    </Row>
  ))

  let clock = 0
  const settle = (maxSteps = 12) => {
    let steps = 0
    while (pending && steps < maxSteps) {
      clock += 16
      const cb = pending
      pending = undefined
      trace.push("frame")
      cb(clock)
      steps++
    }
    if (pending) throw new Error("scheduler failed to settle")
  }
  settle()

  function observe(probes: readonly Point[], event?: EngineEvent): Snapshot {
    const root = tree.root.children[0]
    const scroll = root.children[1]
    const metrics = scrollCtrl.metrics.get()
    const layout: [string, Box][] = []
    function walk(node: HostNode) {
      layout.push([node.spec.kind, box(node.bounds)])
      for (const child of node.layoutChildren) walk(child)
    }
    walk(root)
    const order = capturedInteraction.focusOrder().filter(n => input.focus.hasTarget(n))
    const id = (value: unknown) => value === undefined ? undefined : String(value)
    return {
      layout,
      rows: scroll.children[0].children.map(({ spec, bounds }) => {
        if (spec.kind !== "rect") throw new Error("Expected a card")
        const p = spec.props
        return [String(p.id), bounds.height, Number(p.opacity), p.visibility === "hidden", String(p.style?.fill), Boolean(p.style?.border), Boolean(p.onClick)]
      }),
      scroll: [scroll.contentWidth, metrics.contentHeight, metrics.viewportHeight, metrics.maxOffset, metrics.offset],
      overlay: [...tree.overlays].map(node => Boolean(node.spec.props.modal)),
      ...gpu.observe(),
      accessibility: lastA11y.map(n => [n.role, n.label, box(n.bounds), n.focusable, n.pressable, n.focused]),
      order: order.map(n => String(n.spec.props.id)),
      focus: id(input.focus.focusedNode()?.spec.props.id),
      hover: event?.kind === "hover" ? hover : undefined,
      clicks: [...clicks],
      hits: probes.map(p => [id(capturedInteraction.hitTest(p)?.id), id(capturedInteraction.hitTest(p, "hover")?.id)]),
    }
  }

  function step(next: LogicalAppState, prev: LogicalAppState, event: EngineEvent) {
    trace.length = 0
    gpu.attempts.length = 0
    intermediate = undefined
    switch (event.kind) {
      case "dispose":
        scene.dispose()
        scene.requestFrame()
        scene.requestPresent()
        break
      case "reject-frame":
        gpu.interrupt(1, 0)
        sidebarWidth.set(next.sidebarWidth)
        break
      case "reentrant-request":
        nextWidth = next.sidebarWidth
        sidebarWidth.set(reentrantWidths(prev.sidebarWidth)[0])
        break
      case "click":
        input.click(event)
        break
      case "hover":
        input.hover(event)
        break
      case "tab":
        input.pressKey("Tab", { shiftKey: event.reverse })
        break
      case "scroll":
        // Only external requests drive the controller. Never inject the expected clamped position.
        scrollCtrl.scrollToOffset({ y: event.offset })
        break
      case "invalidate-text":
        scene.invalidateText()
        break
      case "reset-textures":
        gpu.clear()
        scene.invalidateTextures()
        break
      default:
        if (event.kind === "interrupt") gpu.interrupt(event.failures, event.after)
        if (next.caption !== prev.caption) caption.set(next.caption)
        if (next.highlighted !== prev.highlighted) highlighted.set(next.highlighted)
        if (next.dark !== prev.dark) themeSig.set(appThemes[Number(next.dark)])
        if (next.sidebarWidth !== prev.sidebarWidth) sidebarWidth.set(next.sidebarWidth)
        if (next.cards !== prev.cards) cardsSig.set(next.cards)
        if (next.overlay !== prev.overlay) overlay.set(next.overlay)
        if (event.kind === "resize") {
          vpWidthSig.set(vpWidth = event.width)
          vpHeightSig.set(vpHeight = event.height)
          vpScale = event.scale
          scene.requestFrame()
        }
    }
    settle()
    return trace
  }
  return {
    step, observe, attempts: gpu.attempts, intermediate: () => intermediate,
    resources: () => gpu.observe().resources, dispose: () => scene.dispose(),
  }
}

function probesFor(app: LogicalAppState, event?: EngineEvent): Point[] {
  const x = app.sidebarWidth + 16
  const points = [
    { x: 6, y: 6 }, { x: 20, y: 20 }, { x, y: 10 }, { x: x + 4, y: 10 },
    { x: 140, y: 20 }, { x: 140, y: 60 }, { x: 140, y: 120 }, { x: 240, y: 80 },
    { x: 60, y: 50 }, { x: 74, y: 66 }, { x: 30, y: 90 }, { x: 126, y: 99 }, { x: x + 12, y: app.viewportHeight - 6 },
  ]
  if (event?.kind === "click" || event?.kind === "hover") points.push(event)
  return points
}

interface Failure {
  channel: string
  detail: string
}

function compare<T extends object>(actual: T, expected: T): Failure | undefined {
  for (const key of Object.keys(expected) as (keyof T & string)[]) {
    const seen = actual[key]
    const wanted = expected[key]
    if (Bun.deepEquals(seen, wanted, true)) continue
    if (Array.isArray(seen) && Array.isArray(wanted)) {
      let i = 0
      while (i < seen.length && i < wanted.length && Bun.deepEquals(seen[i], wanted[i], true)) i++
      return { channel: key, detail: "[" + i + "] " + JSON.stringify({ actual: seen[i], expected: wanted[i] }) }
    }
    return { channel: key, detail: JSON.stringify({ actual: seen, expected: wanted }) }
  }
}

function replay(
  history: readonly EngineEvent[], drop?: EngineEvent["kind"], layered = false,
): Failure | undefined {
  let app = initialAppState()
  const reference = new ReferenceEngine(layered)
  const live = mountHarness(app, layered)
  let at = "initial"
  try {
    for (let i = -1; i < history.length; i++) {
      const event = history[i]
      const previous = app
      if (event) {
        at = i + " " + event.kind
        app = reduceInput(app, event)
      }
      const probes = probesFor(app, event)
      const interim = event?.kind === "reentrant-request"
        ? reference.step({ ...previous, sidebarWidth: reentrantWidths(previous.sidebarWidth)[0] }, [])
        : undefined
      const expected = event?.kind === "dispose" ? undefined : reference.step(app, probes, event)
      if (event) {
        const frames = expectedFrames(event)
        const trace = event.kind === drop ? [] : live.step(app, previous, event)
        if (frames && !Bun.deepEquals(trace, frames)) return { channel: "schedule", detail: at + " " + trace.join() }
      }
      if (interim) {
        const actual = live.intermediate()
        if (!actual) return { channel: "schedule", detail: at + " no first frame" }
        const { ink, paint, overlayPaint, surface, resources } = interim
        const failure = compare(actual, { ink, paint, overlayPaint, surface, resources })
        if (failure) return { ...failure, detail: at + " first frame " + failure.detail }
      }
      if (!expected) {
        const resources = live.resources()
        if (!Bun.deepEquals(resources, reference.disposedResources())) {
          return { channel: "resources", detail: at + " " + JSON.stringify(resources) }
        }
        break
      }
      const failure = compare(live.observe(probes, event), expected)
      if (failure) return { ...failure, detail: at + " " + failure.detail }
    }
  } catch (error) {
    const channel = error instanceof ObservationError ? error.channel : "exception"
    return { channel, detail: at + " " + String(error) }
  } finally {
    live.dispose()
  }
}

function verify(history: readonly EngineEvent[], label: string, layered = false) {
  const failure = replay(history, undefined, layered)
  if (!failure) return
  const minimal = shrinkTrace(history, sub => replay(sub, undefined, layered)?.channel === failure.channel)
  throw new Error(label + " " + failure.channel + " " + failure.detail +
    "\nReduced " + minimal.length + "/" + history.length + ": " + JSON.stringify(minimal))
}

describe("Incremental scene vs independent reference engine", () => {
  test("every observable agrees at mount and after each event in 128 seeded histories", () => {
    for (let seed = 1; seed <= 128; seed++) {
      verify([...generateHistory(seed * 7919, 44), { kind: "dispose" }], "seed " + seed)
    }
  })

  test("mixed histories agree on both physical target layouts", () => {
    const stress = process.env.SUNGLINT_ORACLE_STRESS === "1"
    for (let seed = 1; seed <= (stress ? 900 : 64); seed++) {
      const history = mixedHistory(seed * 7919, stress ? 108 : 64)
      history.push({ kind: "dispose" })
      for (const layered of [false, true]) verify(history, "mixed " + seed + " layered=" + layered, layered)
    }
  })

  test("wrap changes, style boundaries, shared rasters and resource epochs survive retries", () => {
    for (const layered of [false, true]) verify([
      { kind: "caption", value: { text: "A\nA", lines: 2 } },
      { kind: "caption", value: { text: "A\nA", lines: 1 } },
      { kind: "caption", value: { text: "A\nA", lines: 2 } },
      { kind: "invalidate-text" }, { kind: "reset-textures" },
      { kind: "sidebar", width: 73 },
      { kind: "caption", value: { text: "123456789012345", lines: 1, accent: "条目" } },
      { kind: "reentrant-request" },
      { kind: "caption", value: { text: "abc👩‍💻", lines: 3, accent: "é\r\nnext" } },
      { kind: "caption", value: { text: "abc", lines: 3, accent: "👩‍💻é\r\nnext" } },
      { kind: "caption", value: { text: "", lines: 1 } },
      { kind: "resize", width: 320, height: 180, scale: 2 },
      { kind: "caption", value: { text: "A\nA", lines: 2 } },
      { kind: "interrupt", layer: "both", after: 5, failures: 2 },
      { kind: "reset-textures" }, { kind: "dispose" },
    ], "text and ownership", layered)
  })

  test("nested modals restore only the surviving host at the exposed depth", () => {
    for (const layered of [false, true]) for (const closeBoth of [false, true]) for (const replace of [false, true]) {
      const history: EngineEvent[] = [
        { kind: "click", x: 145, y: 20 }, { kind: "overlay", mode: "modal" }, { kind: "tab", reverse: false },
        { kind: "overlay", mode: "nested" }, { kind: "click", x: 11, y: 80 }, { kind: "tab", reverse: true },
      ]
      if (replace) history.push({ kind: "remove", index: 0 },
        { kind: "insert", key: 1, height: 24, fill: palette[0], clickable: true, at: "head" })
      if (!closeBoth) history.push({ kind: "overlay", mode: "modal" })
      history.push({ kind: "overlay", mode: "closed" }, { kind: "dispose" })
      verify(history, JSON.stringify({ layered, closeBoth, replace }), layered)
    }
  })

  test("a mounted hover observer survives a reactive style update between pointer samples", () => {
    verify([
      { kind: "interrupt", layer: "overlay", after: 1, failures: 2 }, { kind: "click", x: 23, y: 70 },
      { kind: "interrupt", layer: "overlay", after: 0, failures: 2 }, { kind: "hover", x: 59, y: 64 },
    ], "hover")
  })

  test("each interruption prefix preserves shared and independent targets through repeated rejection", () => {
    for (const layered of [false, true]) for (const layer of ["overlay", "content", "both"] as const) {
      for (const after of [0, 1, 2, 3, 4, 5] as const) for (const failures of [1, 2] as const) {
        verify([
          { kind: "overlay", mode: "modal" }, { kind: "interrupt", layer, failures, after },
          { kind: "highlight" }, { kind: "caption", value: { text: "Other", lines: 1 } },
          { kind: "overlay", mode: "nested" }, { kind: "overlay", mode: "closed" }, { kind: "dispose" },
        ], JSON.stringify({ layered, layer, after, failures }), layered)
      }
    }
  })

  test("a warm, fixed projection retries only the changed targets and resumes incremental uploads", () => {
    for (const layered of [false, true]) {
      let app = initialAppState()
      const live = mountHarness(app, layered)
      function send(event: EngineEvent) {
        const prev = app
        app = reduceInput(prev, event)
        live.step(app, prev, event)
      }
      try {
        send({ kind: "overlay", mode: "modal" })
        for (const layer of ["content", "overlay", "both"] as const) {
          send({ kind: "interrupt", layer, after: 5, failures: 2 })
          const content = !layered || layer !== "overlay", popup = layered && layer !== "content"
          expect(live.attempts).toEqual([[content, popup, false], [content, popup, true], [content, popup, true]])
          send({ kind: "highlight" })
          expect(live.attempts).toEqual([[!layered, layered, false]])
        }
      } finally { live.dispose() }
    }
  })

  test("focus history, restoration, clips and offsets survive structural changes", () => {
    for (const modal of [false, true]) for (const remove of [false, true]) {
      verify([
        { kind: "click", x: 145, y: 20 },
        { kind: "tab", reverse: false },
        { kind: "overlay", mode: modal ? "modal" : "popover" },
        { kind: "tab", reverse: true },
        { kind: "click", x: 140, y: 120 },
        ...(remove ? [{ kind: "remove" as const, index: 2 }] : []),
        { kind: "overlay", mode: "closed" },
        { kind: "insert", key: 10, height: 250, fill: palette[0], at: "head", clickable: true },
        { kind: "scroll", offset: 52 },
        { kind: "resize", width: 300, height: 205, scale: 2 },
        { kind: "remove", index: 0 },
        { kind: "insert", key: 11, height: 200, fill: palette[1], at: "tail", clickable: false },
        { kind: "reject-frame" }, { kind: "reentrant-request" }, { kind: "dispose" },
      ], JSON.stringify({ modal, remove }))
    }
  })

  test("the reference and its inputs have no runtime, renderer or harness dependencies", async () => {
    const scanner = new Bun.Transpiler({ loader: "ts" })
    for (const file of ["reference-engine", "engine-fixture"]) {
      const source = await Bun.file(new URL("./" + file + ".ts", import.meta.url)).text()
      const modules = scanner.scanImports(source).map(item => item.path)
      expect(modules).toEqual(file === "reference-engine" ? ["./engine-fixture"] : [])
    }
  })

  test("the extended channels detect lost inputs even when geometry or all visible pixels agree", () => {
    const faults: [EngineEvent[], EngineEvent["kind"], string][] = [
      [[{ kind: "caption", value: { text: "Other", lines: 2 } }], "caption", "ink"],
      [[{ kind: "invalidate-text" }], "invalidate-text", "resources"],
      [[{ kind: "reset-textures" }], "reset-textures", "resources"],
      [[{ kind: "overlay", mode: "modal" }, { kind: "highlight" }], "highlight", "overlayPaint"],
      [[{ kind: "overlay", mode: "nested" }], "overlay", "overlay"],
      [[{ kind: "interrupt", layer: "content", after: 5, failures: 2 }], "interrupt", "schedule"],
    ]
    for (const [history, drop, channel] of faults) {
      expect(replay(history, undefined, true)).toBeUndefined()
      expect(replay(history, drop, true)?.channel).toBe(channel)
    }
  })

  test("dropping an input on the production side is observable and shrinks to the same failure", () => {
    const scroll: EngineEvent = { kind: "scroll", offset: 75 }
    const insert: EngineEvent = { kind: "insert", key: 20, height: 245, fill: palette[0], at: "head", clickable: true }
    const history: EngineEvent[] = [
      scroll, { kind: "theme", dark: true }, insert, { kind: "reverse" }, scroll, { kind: "tab", reverse: true },
    ]
    expect(replay(history)).toBeUndefined()
    const fails = (candidate: readonly EngineEvent[]) => replay(candidate, "scroll")?.channel === "scroll"
    expect(fails(history)).toBe(true)
    expect(shrinkTrace(history, fails)).toEqual([insert, scroll])
    const faults: [EngineEvent, string][] = [
      [{ kind: "mutate", index: 0, fill: "#be123c" }, "rows"],
      [{ kind: "theme", dark: true }, "paint"],
      [{ kind: "sidebar", width: 114 }, "layout"],
      [{ kind: "hover", x: 125, y: 18 }, "hover"],
      [{ kind: "click", x: 125, y: 18 }, "accessibility"],
      [{ kind: "reject-frame" }, "schedule"],
    ]
    for (const [event, channel] of faults) {
      expect(replay([event])).toBeUndefined()
      expect(replay([event], event.kind)?.channel).toBe(channel)
    }
  })
})
