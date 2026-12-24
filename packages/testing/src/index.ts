import type { AccessibilityRole, Child, Clipboard, DropEffect, InputModifiers, Point, ReadonlySignal, Size, Theme, VideoHost, WheelSampleMeta } from "@sunglint/ui"
import {
  AnnouncerContext, ClipboardContext, FineTree, VideoContext, createComponent, createMemoryClipboard, createMemoryVideoHost, createScene,
  type AccessibilityNode, type Announcer, type LiveAnnouncement, type LiveRegionPoliteness, type MemoryClipboard, type MemoryClipboardOptions,
  type MemoryVideoHost, type MemoryVideoPlayer, type SharedSceneBackend,
} from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { HeadlessInput, type KeyOptions, type TestDragOverOptions, type TestDropOptions } from "./input"
import { headlessResources } from "./resources"
import { headlessText } from "./text"
import { createHeadlessSceneBackend } from "./wasm"

export {
  createMemoryClipboard, createMemoryVideoHost,
  type AccessibilityNode, type LiveAnnouncement, type LiveRegionPoliteness, type MemoryClipboard, type MemoryClipboardOptions,
  type MemoryVideoHost, type MemoryVideoPlayer,
} from "@sunglint/ui/host"
export { createHeadlessSceneBackend } from "./wasm"
export type { KeyOptions, TestDragOverOptions, TestDropOptions } from "./input"

export type NameMatcher = string | RegExp
export type TestTarget = AccessibilityNode | Readonly<Point>

export interface RoleQuery {
  name?: NameMatcher
  /** Restrict matches to descendants owned by this container accessibility node (`parentId` chain). */
  within?: AccessibilityNode
}

export interface RenderOptions {
  /** Scene size in CSS pixels. Defaults to 800 × 600. */
  size?: Readonly<Size>
  /** Defaults to darkTheme from @sunglint/tailwind, as the web and native hosts do. */
  theme?: ReadonlySignal<Theme>
  /** Clipboard backend for `useClipboard()`. Defaults to a fresh in-memory clipboard. */
  clipboard?: Clipboard
  /** Video host backend for `<Video>` and `createVideoPlayer()`. Defaults to a fresh in-memory video host. */
  video?: VideoHost
  /**
   * Optional shared SoA layout backend. Defaults to a synchronously instantiated `WasmSceneCore`
   * from the process-cached `WebAssembly.Module`.
   */
  sharedBackend?: SharedSceneBackend
  onOpenLink?(url: string): void
}

function matches(name: NameMatcher | undefined): (label: string) => boolean {
  if (name === undefined) return () => true
  if (typeof name === "string") return label => label === name
  const pattern = new RegExp(name)
  return label => {
    pattern.lastIndex = 0
    return pattern.test(label)
  }
}

function describe(name: NameMatcher): string {
  return typeof name === "string" ? JSON.stringify(name) : String(name)
}

function viewport({ width, height }: Readonly<Size>) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
    throw new RangeError("Expected a finite, non-negative scene size.")
  }
  return { width, height, scale: 1 }
}

class HeadlessTree extends FineTree {
  flushedEffects = false

  override flushEffects(): void {
    this.flushedEffects = this.hasReactiveWork
    super.flushEffects()
  }
}

/**
 * Mount a Sunglint view in an isolated scene with a manually advanced clock. The view is a factory because host
 * nodes can only be created inside a mounted scene: `render(() => <App />)`.
 */
export function render(view: () => Child, options: RenderOptions = {}) {
  let size = viewport(options.size ?? { width: 800, height: 600 })
  let now = 0
  let mounted = true
  let pending: ((now: number) => void) | undefined
  let nodes: readonly AccessibilityNode[] = []
  const seen = new WeakSet<AccessibilityNode>()
  const announcements: LiveAnnouncement[] = []
  let input!: HeadlessInput
  const clipboard = options.clipboard ?? createMemoryClipboard()
  const ownedVideoHost = options.video ? undefined : createMemoryVideoHost()
  const videoHost: VideoHost = options.video ?? ownedVideoHost!
  const onAnnounce = (message: string, politeness: LiveRegionPoliteness = "polite") => {
    const trimmed = message.trim()
    if (trimmed) announcements.push({ message: trimmed, politeness })
  }
  const ownedSharedBackend = options.sharedBackend === undefined ? createHeadlessSceneBackend() : undefined
  const sharedBackend: SharedSceneBackend = options.sharedBackend ?? ownedSharedBackend!
  const tree = new HeadlessTree()
  const scene = createScene({
    ...headlessResources(), text: headlessText, theme: options.theme ?? { get: () => darkTheme },
    viewTree: tree,
    sharedBackend,
    viewport: () => size,
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput(interaction) {
      return input = new HeadlessInput(interaction, () => size, headlessText, options.onOpenLink ?? (() => {}))
    },
    onAccessibility(next) {
      nodes = next
      for (const node of next) seen.add(node)
    },
    onAnnounce,
    onError(error) {
      mounted = false
      ownedSharedBackend?.dispose()
      throw error
    },
  })
  const announce: Announcer = (message, politeness = "polite") => scene.announce(message, politeness)

  function assertMounted(): void {
    if (!mounted) throw new Error("The test scene has been unmounted.")
  }

  function flush(): boolean {
    assertMounted()
    const callback = pending
    pending = undefined
    callback?.(now)
    return callback !== undefined
  }

  function flushUpdates(): void {
    // Effects run after layout and can schedule another frame. Animations still advance only with the test clock.
    for (let frame = 0; frame < 100; frame++) {
      if (!flush() || !pending || !tree.flushedEffects) return
    }
    scene.fail(new Error("The test scene did not settle after 100 frames at the current time."))
  }

  function interact<T>(action: () => T): T {
    flushUpdates()
    const result = action()
    if (mounted) flushUpdates()
    return result
  }

  /** Remount the scene with a new view. State inside the old view is discarded: drive reactive props from signals instead. */
  function rerender(next: () => Child): void {
    assertMounted()
    try {
      scene.update(() => createComponent(ClipboardContext.Provider, {
        value: clipboard,
        get children() {
          return createComponent(VideoContext.Provider, {
            value: videoHost,
            get children() {
              return createComponent(AnnouncerContext.Provider, {
                value: announce,
                get children() { return next() },
              })
            },
          })
        },
      }))
    } catch (error) {
      scene.fail(error)
    }
    flushUpdates()
  }

  function snapshot(): readonly AccessibilityNode[] {
    assertMounted()
    return nodes
  }

  function isWithin(node: AccessibilityNode, ancestorId: number, byId: Map<number, AccessibilityNode>): boolean {
    let parentId = node.parentId
    while (parentId !== undefined) {
      if (parentId === ancestorId) return true
      parentId = byId.get(parentId)?.parentId
    }
    return false
  }

  function queryAllByRole(role: AccessibilityRole, { name, within }: RoleQuery = {}): readonly AccessibilityNode[] {
    const labelMatches = matches(name)
    const all = snapshot()
    if (!within) return all.filter(node => node.role === role && labelMatches(node.label))
    const byId = new Map(all.map(n => [n.id, n]))
    return all.filter(node => node.role === role && labelMatches(node.label) && isWithin(node, within.id, byId))
  }

  function queryLabels(name: NameMatcher): readonly AccessibilityNode[] {
    const labelMatches = matches(name)
    return snapshot().filter(node => labelMatches(node.label))
  }

  function single(results: readonly AccessibilityNode[], query: string, required: true): AccessibilityNode
  function single(results: readonly AccessibilityNode[], query: string, required: false): AccessibilityNode | null
  function single(results: readonly AccessibilityNode[], query: string, required: boolean): AccessibilityNode | null {
    if (results.length > 1) throw new Error(`Found ${results.length} visible nodes matching ${query}. Use a more specific query.`)
    if (results.length === 1) return results[0]
    if (!required) return null
    const visible = nodes.slice(0, 8).map(node => `${node.role} ${describe(node.label)}`).join(", ")
    throw new Error(`No visible node matched ${query}. Visible nodes include ${visible || "(none)"}.`)
  }

  function roleQuery(role: AccessibilityRole, { name }: RoleQuery = {}): string {
    return name === undefined ? `role "${role}"` : `role "${role}" named ${describe(name)}`
  }

  function current(node: AccessibilityNode): AccessibilityNode {
    if (!seen.has(node)) throw new TypeError("Expected a node from this test scene.")
    const result = nodes.find(candidate => candidate.id === node.id)
    if (!result) throw new Error(`Node ${describe(node.label)} is no longer visible.`)
    return result
  }

  function point(target: TestTarget): Point {
    if (!("id" in target)) return { x: target.x, y: target.y }
    const { x, y, width, height } = current(target).bounds
    return { x: x + width / 2, y: y + height / 2 }
  }

  rerender(view)
  return {
    clipboard,
    /** In-memory video host when no custom `options.video` was supplied. */
    video: ownedVideoHost,
    /** Recorded screen-reader announcements from `useAnnouncer()` and `accessibility={{ liveRegion }}`. */
    announcements: announcements as readonly LiveAnnouncement[],
    clearAnnouncements(): void {
      announcements.length = 0
    },
    snapshot,
    queryAllByRole,
    getByRole(role: AccessibilityRole, query?: RoleQuery): AccessibilityNode {
      return single(queryAllByRole(role, query), roleQuery(role, query), true)
    },
    queryByRole(role: AccessibilityRole, query?: RoleQuery): AccessibilityNode | null {
      return single(queryAllByRole(role, query), roleQuery(role, query), false)
    },
    getByLabel(name: NameMatcher): AccessibilityNode {
      return single(queryLabels(name), `label ${describe(name)}`, true)
    },
    queryByLabel(name: NameMatcher): AccessibilityNode | null {
      return single(queryLabels(name), `label ${describe(name)}`, false)
    },
    /** Deliver a primary pointer press and release. Node targets use their current visible center. */
    click(target: TestTarget, modifiers?: Partial<InputModifiers>): boolean {
      return interact(() => input.click(point(target), modifiers))
    },
    /** Press at `from`, move to `to`, and release. */
    drag(from: TestTarget, to: TestTarget, modifiers?: Partial<InputModifiers>): boolean {
      return interact(() => input.drag(point(from), point(to), modifiers))
    },
    /** Move the pointer to the target or clear hover when omitted. */
    hover(target?: TestTarget, modifiers?: Partial<InputModifiers>): void {
      interact(() => input.hover(target && point(target), modifiers))
    },
    /** Send a wheel event in CSS pixels. A number gives the vertical delta. */
    scroll(target: TestTarget, delta: number | Point, modifiers?: Partial<InputModifiers>, meta?: WheelSampleMeta): boolean {
      return interact(() => input.scroll(point(target), delta, modifiers, meta))
    },
    /** Open a context menu (right-click) at the target point or node center. */
    contextMenu(target: TestTarget): boolean {
      return interact(() => input.contextMenu(point(target)))
    },
    /** Move an external drag payload over the target point or node center. */
    dragOver(target: TestTarget, options?: TestDragOverOptions, modifiers?: Partial<InputModifiers>): DropEffect {
      return interact(() => input.dragOver(point(target), options, modifiers))
    },
    /** Leave the surface with an active external drag payload. */
    dragLeave(): void {
      interact(() => input.dragLeave())
    },
    /** Drop an external drag payload onto the target point or node center. */
    drop(target: TestTarget, options?: TestDropOptions, modifiers?: Partial<InputModifiers>): boolean {
      return interact(() => input.drop(point(target), options, modifiers))
    },
    focus(target: AccessibilityNode): boolean {
      return interact(() => scene.performAccessibility({ id: current(target).id, action: "focus" }))
    },
    /** Deliver the assistive-technology `press` action, as a screen reader or agent would. */
    press(target: AccessibilityNode): boolean {
      return interact(() => scene.performAccessibility({ id: current(target).id, action: "press" }))
    },
    pressKey(key: string, options?: KeyOptions): boolean {
      return interact(() => input.pressKey(key, options))
    },
    /** Commit text to the focused editor or stream. */
    typeText(text: string): boolean {
      return interact(() => input.typeText(text))
    },
    rerender,
    resize(next: Readonly<Size>): void {
      assertMounted()
      size = viewport(next)
      scene.requestFrame()
      flushUpdates()
    },
    /** Process one pending scene frame at the current virtual time. */
    flush,
    /** Increase the scene clock and process one pending frame. */
    advanceTime(milliseconds: number): void {
      assertMounted()
      const next = now + milliseconds
      if (!Number.isFinite(next) || milliseconds < 0) throw new RangeError("Expected a finite, non-negative time step.")
      now = next
      flush()
    },
    unmount(): void {
      if (!mounted) return
      mounted = false
      scene.dispose()
      ownedSharedBackend?.dispose()
    },
  }
}

export type RenderResult = ReturnType<typeof render>
