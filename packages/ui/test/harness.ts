// Shared headless scenes for the runtime tests: headless text, images and input, and a frame clock the test drives.
import { fallbackTheme, signal, type Child } from "@sunglint/ui"
import type { Bounds, Point } from "@sunglint/ui"
import {
  FineTree, PointerSession, type AccessibilityNode, SceneFocus, createScene, type FocusTarget, type FrameStats, type HostNode, type RenderFrame,
  type SceneInput, type SceneInteraction, type ScenePresenter,
} from "@sunglint/ui/host"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { testLight } from "./themes"

export interface Viewport { width: number; height: number; scale: number }

export interface MountOptions {
  reduceMotion?: boolean
  viewport?: Viewport
  /** Mount without a root theme, as a host without one does. Defaults to a signal of the fallback theme. */
  unthemed?: boolean
}

/** Mount `factory` in a headless scene. Frames run only when the test calls `tick`. */
export function mountScene(factory: () => Child, options: MountOptions = {}) {
  const tree = new FineTree()
  const theme = signal({ ...fallbackTheme, motion: { reduce: options.reduceMotion ?? false } })
  const viewport = options.viewport ?? { width: 400, height: 300, scale: 1 }
  const frames: FrameStats[] = []
  let input!: HeadlessInput
  let lastFrame: RenderFrame | undefined
  let pending: ((now: number) => void) | undefined
  let now = 0

  const presenter: ScenePresenter = {
    render(frame) {
      lastFrame = frame
      return { drawCalls: frame.batches.length, orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0 }
    },
    dispose() {},
  }

  const scene = createScene({
    ...headlessResources(),
    viewTree: tree,
    theme: options.unthemed ? undefined : theme,
    presenter,
    text: headlessText,
    viewport: () => viewport,
    onFrame(stats) { frames.push(stats) },
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput(interaction) {
      return input = new HeadlessInput(interaction, () => viewport, headlessText, () => {})
    },
    onError(error) { throw error },
  })

  if (options.unthemed) tree.mount(factory)
  else tree.mount(factory, theme)

  /** Advance the clock and run the scheduled frame. Returns its stats, or `undefined` when nothing was scheduled. */
  function tick(dtMs = 16): FrameStats | undefined {
    const callback = pending
    if (!callback) return undefined
    pending = undefined
    now += dtMs
    const before = frames.length
    callback(now)
    return frames.length > before ? frames[frames.length - 1] : undefined
  }

  return {
    tree,
    theme,
    scene,
    tick,
    get input() { return input },
    get lastFrame() { return lastFrame },
    get frames() { return frames },
    get hasPendingFrame() { return pending !== undefined },
    get now() { return now },
    dispose() { scene.dispose() },
  }
}

export const noop = () => {}
export const unexpected = (): never => { throw new Error("This scene uses no text or image resources.") }

/** Text services for scenes that lay out no text. */
export const noText = {
  clearCache: noop, measureText: unexpected, wrapEditorText: unexpected, prepareText: unexpected, prepareParagraph: unexpected,
}

/** Text, line and image services and a presenter for scenes that draw no text or images and check no uploads. */
export const noResources = {
  text: noText,
  lineTextures: { emitText: unexpected, emitTextLine: unexpected, emitParagraph: unexpected, prune: noop, dispose: noop },
  imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
  presenter: {
    render: () => ({ orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0 }),
    dispose: noop,
  },
}

/** A frame clock for `createScene`: pass `requestFrame` to the scene and call `run` to render the scheduled frame. */
export function manualFrames() {
  let pending: ((now: number) => void) | undefined
  return {
    requestFrame(callback: (now: number) => void) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    get pending() { return pending !== undefined },
    /** Render the scheduled frame at `now`, if any. */
    run(now: number) {
      const callback = pending
      pending = undefined
      callback?.(now)
    },
  }
}

/** A focused host whose views get no text services. */
export function focusInput(interaction: SceneInteraction, focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop }, interaction)) {
  return {
    focus,
    viewHost: (node: HostNode, bounds: () => Bounds) => ({
      text: noText, clientBounds: bounds, isFocused: () => true,
      registerFocus: (target: FocusTarget) => focus.register(node, target),
    }),
    openLink: noop,
  }
}

/** A scene of the given size whose pointer input runs through a real `PointerSession`. */
export function createPointerScene(width = 300, height = 300) {
  const frames = manualFrames()
  const cursors: (string | undefined)[] = []
  const tree = new FineTree(noop, noop)
  let session!: PointerSession
  let interaction!: SceneInteraction
  let focus!: SceneFocus
  const scene = createScene({
    ...noResources,
    viewTree: tree,
    theme: { get: () => testLight },
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame: frames.requestFrame,
    onError(error) { throw error },
    connectInput(sceneInteraction): SceneInput {
      interaction = sceneInteraction
      const host = focusInput(sceneInteraction)
      focus = host.focus
      session = new PointerSession(sceneInteraction, {
        contains: p => p.x >= 0 && p.y >= 0 && p.x < width && p.y < height,
        clearFocus: () => host.focus.clearFocus(),
        setCursor: cursor => cursors.push(cursor),
      })
      return {
        ...host,
        pointer: {
          reconcile: changed => session.reconcile(changed),
          removeTarget: target => session.removeTarget(target),
          dispose: () => session.dispose(),
        },
      }
    },
  })
  return {
    scene,
    tree,
    cursors,
    get session() { return session },
    get interaction() { return interaction },
    get focus() { return focus },
    tick: frames.run,
    dispose() { scene.dispose() },
  }
}

/**
 * A presenter that consumes every table each frame and reports the records it wrote. `onRender` sees the frame before
 * its tables are flushed.
 */
export function tablePresenter(onRender?: (frame: RenderFrame) => void, partialRedraw = false): ScenePresenter {
  return {
    partialRedraw,
    render(frame) {
      onRender?.(frame)
      const { tables, batches } = frame
      return {
        orderWrites: tables.order.flush(noop), instanceWrites: tables.instances.flush(noop),
        rectWrites: tables.rects.flush(noop), anchorWrites: tables.anchors.flush(noop),
        uniformWrites: tables.uniforms?.flush(noop) ?? 0, textureUploads: 0, drawCalls: batches.length,
      }
    },
    uploadTexture: unexpected,
    releaseTexture: noop,
    dispose: noop,
  } as ScenePresenter
}

/** Input for a scene that routes no pointer or keyboard events and hosts no views. */
export function noInput() {
  return {
    focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
    pointer: { reconcile: noop, dispose: noop },
    viewHost: unexpected,
    openLink: unexpected,
  }
}

/**
 * A scene without text or images on a `FineTree` the test mounts into, with a strict frame clock: `tick` fails when
 * nothing is scheduled, and `settle` runs frames until the scene is idle.
 */
export function stubScene(
  size: { width: number; height: number } = { width: 100, height: 100 },
  reportAccessibility = false,
) {
  let pending: ((now: number) => void) | undefined
  let time = 0
  let interaction: SceneInteraction | undefined
  let accessibility: readonly AccessibilityNode[] = []
  const viewport = { width: size.width, height: size.height, scale: 1 }
  const frames: FrameStats[] = []
  const tree = new FineTree(noop, noop)
  const scene = createScene({
    ...noResources,
    presenter: tablePresenter(),
    viewTree: tree,
    viewport: () => viewport,
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput(sceneInteraction) {
      interaction = sceneInteraction
      return { ...focusInput(sceneInteraction), pointer: { reconcile: noop, dispose: noop } }
    },
    onAccessibility: reportAccessibility ? nodes => { accessibility = nodes } : undefined,
    onFrame(frame) { frames.push(frame) },
    onError(error) { throw error },
  })
  function tick() {
    if (!pending) throw new Error("Expected a scheduled frame.")
    const callback = pending
    pending = undefined
    callback(time += 16)
  }
  return {
    scene, tree, viewport, frames, tick,
    hasPendingFrame: () => pending !== undefined,
    accessibility: () => accessibility,
    wheel: (delta: number | Point, point: Point = { x: 10, y: 10 }) => interaction!.scroll(point, delta, "pixel"),
    hitTest: (point: Point) => interaction!.hitTest(point),
    /** Run frames until the scene is idle. */
    settle() {
      for (let count = 0; pending; count++) {
        if (count > 20) throw new Error("The scene did not settle.")
        tick()
      }
    },
  }
}

/** A seeded xorshift generator of numbers in [0, 1) for property tests. */
export function random(seed: number): () => number {
  // Scramble the seed: xorshift's first outputs from a small seed are small too.
  let state = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0 || 1
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4294967296
  }
}
