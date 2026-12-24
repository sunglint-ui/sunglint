import { contains, sameBox } from "../render/box"
import { createContext, useContext } from "./context"
import { CAP_GEOMETRY_OBS, CAP_PRESENTATION, widenHostCapability } from "./capability"
import { HG_BOUNDS_H, HG_BOUNDS_W, SOA_GEO_STRIDE, soaHandleChunk, soaHandleSlot } from "./soa-store"
import type { HostNode } from "./tree-nodes"
import { interactionOf, type Bounds, type Key, type Point, type Size } from "./views"
import { Observation } from "./reactive"

export interface AccessibilityInteraction {
  observeAccessibility(node: HostNode, enabled: boolean): unknown
  accessibilityBounds(node: HostNode, local?: Readonly<Bounds>, projection?: unknown): Bounds | undefined
  focusSequence(): readonly HostNode[]
  focusAllowed(node: HostNode): boolean
  containsHitAt(node: HostNode, point: Point): boolean
}

export type AccessibilityRole = "text" | "heading" | "img" | "button" | "link" |
  "switch" | "checkbox" | "radio" | "slider" | "progressbar" | "textbox" | "spinbutton" |
  "combobox" | "option" | "tab" | "menuitem" | "tree" | "treeitem" |
  "navigation" | "menu" | "tablist" | "tabpanel" | "listbox" | "radiogroup" | "dialog"

export type AccessibilityCurrent = boolean | "page" | "step" | "location" | "date" | "time"

const CONTAINER_ROLES = new Set<AccessibilityRole>([
  "navigation", "menu", "tablist", "tabpanel", "listbox", "radiogroup", "dialog", "tree",
])

function containerId(nodes: readonly AccessibilityNode[]): number | undefined {
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (CONTAINER_ROLES.has(nodes[i].role)) return nodes[i].id
  }
}

export type AccessibilityValue = string | number

export type LiveRegionPoliteness = "polite" | "assertive"

export interface LiveAnnouncement {
  readonly message: string
  readonly politeness: LiveRegionPoliteness
}

export type Announcer = (message: string, politeness?: LiveRegionPoliteness) => void

export const AnnouncerContext = createContext<Announcer | undefined>(undefined)

/**
 * Returns a function that announces dynamic status updates to assistive technology
 * (screen readers on Web, VoiceOver on macOS, UI Automation on Windows, AT-SPI on Linux, and
 * recorded announcements in `@sunglint/testing`).
 */
export function useAnnouncer(): Announcer {
  const announcer = useContext(AnnouncerContext)
  return (message, politeness = "polite") => {
    const trimmed = message.trim()
    if (!trimmed) return
    announcer?.(trimmed, politeness)
  }
}

export interface AccessibilityProps {
  /** Stable within a Rect that exposes several accessible elements. */
  key?: Key
  /** Key of an owning accessibility element in the same Rect (for example, a `tree` owning its `treeitem` rows). */
  parentKey?: Key
  role: AccessibilityRole
  label: string
  /** Optional subregion in the Rect's local coordinates. */
  bounds?: Readonly<Bounds>
  disabled?: boolean
  /** Checked state, or the pressed state of a toggle button. */
  checked?: boolean | "mixed"
  selected?: boolean
  expanded?: boolean
  /** Indicates the current item within a navigation landmark, pagination, breadcrumb, or step flow (`aria-current`). */
  current?: AccessibilityCurrent
  /** 1-based hierarchy level for headings and tree items. */
  level?: number
  value?: AccessibilityValue
  min?: number
  max?: number
  step?: number
  multiline?: boolean
  /** Announce changes to this element's accessible label or value via the host live region. */
  liveRegion?: LiveRegionPoliteness
  onPress?(): void
  /** Semantic accessibility sugar for `expand` / `collapse` actions (falls back to `onPress` when omitted). */
  onExpand?(expanded: boolean): void
  onSetValue?(value: AccessibilityValue): void
  onAdjust?(direction: -1 | 1): void
}

type Description = AccessibilityProps | readonly AccessibilityProps[] | false | undefined
export type Accessibility = Description | ((size: Readonly<Size>) => Description)

function canFocus(props: AccessibilityProps): boolean {
  return !props.disabled || props.role === "menuitem"
}

export interface AccessibilityNode extends Readonly<Omit<AccessibilityProps, "key" | "parentKey" | "bounds" | "onPress" | "onExpand" | "onSetValue" | "onAdjust">> {
  readonly id: number
  /** ID of the owning accessibility element when declared via `parentKey`. */
  readonly parentId?: number
  readonly bounds: Readonly<Bounds>
  readonly focused: boolean
  readonly focusable: boolean
  readonly pressable: boolean
  readonly editable: boolean
  readonly adjustable: boolean
}

export type AccessibilityAction = { id: number } & (
  { action: "press"; point?: Readonly<Point> } |
  { action: "focus" | "increment" | "decrement" | "expand" | "collapse" } |
  { action: "setValue"; value: AccessibilityValue }
)

function accessibilityProp(node: HostNode): Accessibility {
  const spec = node.spec
  if (spec.kind === "text" || spec.kind === "paragraph") return spec.props.accessibility
  return interactionOf(spec)?.accessibility ?? node.interactAria
}

function describe(node: HostNode): readonly AccessibilityProps[] {
  const spec = node.spec
  const accessibility = accessibilityProp(node)
  if (spec.kind !== "text" && spec.kind !== "paragraph" && !interactionOf(spec)) return []
  const description = typeof accessibility === "function" ? accessibility(node.bounds) : accessibility
  if (Array.isArray(description)) return description
  if (description) return [description as AccessibilityProps]
  if (accessibility !== undefined) return []
  const label = spec.kind === "text" ? spec.props.text :
    spec.kind === "paragraph" ? spec.props.runs.map(run => run.text).join("") : ""
  return label.trim() ? [{ role: "text", label }] : []
}

function sameNode(a: AccessibilityNode, b: AccessibilityNode): boolean {
  return a.id === b.id && a.parentId === b.parentId && sameBox(a.bounds, b.bounds) &&
    a.role === b.role && a.label === b.label && a.disabled === b.disabled &&
    a.checked === b.checked && a.selected === b.selected && a.expanded === b.expanded &&
    a.current === b.current && a.level === b.level &&
    Object.is(a.value, b.value) && Object.is(a.min, b.min) && Object.is(a.max, b.max) && Object.is(a.step, b.step) &&
    a.multiline === b.multiline && a.liveRegion === b.liveRegion && a.focused === b.focused && a.focusable === b.focusable &&
    a.pressable === b.pressable && a.editable === b.editable && a.adjustable === b.adjustable
}

function liveRegionMessage(node: AccessibilityNode): string {
  const label = node.label.trim()
  const value = node.value === undefined ? "" : String(node.value).trim()
  if (label && value) return `${label}: ${value}`
  return label || value
}

type MutableNode = { -readonly [K in keyof AccessibilityNode]: AccessibilityNode[K] }

function copyBounds({ x, y, width, height }: Readonly<Bounds>): Bounds { return { x, y, width, height } }

interface ElementDescription {
  id?: number
  placed: boolean
  hasLabel: boolean
  key: Key
  parentKey?: Key
  local?: Bounds
  bounds?: Bounds
  fields: Omit<MutableNode, "id" | "bounds" | "parentId" | "focused">
}

interface HostSemantics {
  node: HostNode
  observation: Observation
  dirty: boolean
  queued: boolean
  live: boolean
  projection?: unknown
  inputWidth?: number
  inputHeight?: number
  parent?: number
  container?: number
  descriptions: ElementDescription[]
  nodes: readonly AccessibilityNode[]
  start: number
  order: number
}

const emptyNodes: readonly AccessibilityNode[] = []

export class AccessibilityTree {
  private readonly keys = new WeakMap<HostNode, Map<Key, number>>()
  private readonly entries = new Map<number, HostNode>()
  private hosts = new Map<HostNode, HostSemantics>()
  private order?: readonly HostNode[]
  private pending: HostSemantics[] = []
  private focused?: HostNode
  private geometryDirty = true
  private checkParents = false
  private containers = 0
  private readonly liveRegions = new Map<number, string>()
  private liveRegionsInitialized = false
  private nextId = 0
  private published: readonly AccessibilityNode[] = emptyNodes
  private readonly focusObservation: Observation
  dirty = true
  /** Focus moved, or the focused host's description changed: the user is waiting to hear this update. */
  focusDirty = false

  constructor(
    private readonly interaction: AccessibilityInteraction,
    private readonly focus: {
      focusedNode?(): HostNode | undefined
      hasTarget(node: HostNode): boolean
      focusNode?(node: HostNode): boolean
    },
    private readonly publish: (nodes: readonly AccessibilityNode[]) => void,
    private readonly wake: () => void,
    private readonly onAnnounce?: (message: string, politeness: LiveRegionPoliteness) => void,
  ) {
    this.focusObservation = new Observation(() => this.requestUpdate(true))
  }

  private requestUpdate(focus: boolean): void {
    if (this.dirty && (!focus || this.focusDirty)) return
    this.dirty = true
    this.focusDirty ||= focus
    this.wake()
  }

  /** Order, parent relationships and screen position are independent. */
  invalidateOrder(): void {
    this.dirty = this.checkParents = true
  }

  invalidateAllGeometry(): void {
    this.geometryDirty = this.dirty = true
  }

  invalidateGeometry(moved: readonly HostNode[]): void {
    if (moved.length === this.hosts.size) {
      this.geometryDirty = this.dirty = true
      return
    }
    for (const node of moved) {
      const host = this.hosts.get(node)
      if (!host) continue
      // A translation alone needs new world bounds, even when the local size is identical.
      for (const item of host.descriptions) item.placed = false
      this.queue(host)
      this.dirty = true
    }
  }

  private queue(host: HostSemantics | undefined): void {
    if (!host || host.queued) return
    host.queued = true
    this.pending.push(host)
  }

  private observe(node: HostNode): HostSemantics {
    const observation = new Observation(() => {
      host.dirty = true
      this.queue(host)
      this.requestUpdate(node === this.focused)
    })
    const host: HostSemantics = { node, observation, dirty: true, queued: false, live: false, descriptions: [], nodes: emptyNodes, start: 0, order: 0 }
    node.accessibilityObservation = observation
    widenHostCapability(node, CAP_GEOMETRY_OBS | CAP_PRESENTATION)
    return host
  }

  private forget(host: HostSemantics): void {
    this.interaction.observeAccessibility(host.node, false)
    if (host.container !== undefined) this.containers--
    host.observation.clear()
    if (host.node.accessibilityObservation === host.observation) host.node.accessibilityObservation = undefined
    for (const item of host.nodes) this.entries.delete(item.id)
  }

  private read(host: HostSemantics): void {
    const { node, descriptions } = host
    host.observation.run(() => {
      const propsList = describe(node)
      host.live = false
      for (let i = 0; i < propsList.length; i++) {
        const props = propsList[i]
        const { key = i, parentKey, bounds, onPress, onExpand: _onExpand, onSetValue, onAdjust, ...fields } = props
        if (fields.liveRegion) host.live = true
        const previous = descriptions[i]
        const enabled = !props.disabled
        const value = fields as ElementDescription["fields"]
        value.focusable = canFocus(props) && this.focus.hasTarget(node)
        value.pressable = enabled && Boolean(onPress)
        value.editable = enabled && Boolean(onSetValue)
        value.adjustable = enabled && Boolean(onAdjust)
        if (previous) {
          if (previous.key !== key) previous.id = undefined
          previous.key = key
          previous.parentKey = parentKey
          previous.fields = value
          previous.hasLabel = value.label.trim().length > 0
          if (!sameBox(previous.local, bounds)) {
            previous.local = bounds && copyBounds(bounds)
            previous.placed = false
          }
        } else descriptions.push({
          key, parentKey, local: bounds && copyBounds(bounds), fields: value,
          placed: false, hasLabel: value.label.trim().length > 0,
        })
      }
      descriptions.length = propsList.length
    })
    host.projection = this.interaction.observeAccessibility(node, descriptions.length > 0 || typeof accessibilityProp(node) === "function")
  }

  private containerParentId(node: HostNode): number | undefined {
    if (!this.containers) return
    let cur = node.owner
    while (cur && cur.kind === "host") {
      const id = this.hosts.get(cur)?.container
      if (id !== undefined) return id
      cur = cur.owner
    }
    return undefined
  }

  private project(host: HostSemantics, reread: boolean, geometry: boolean): readonly AccessibilityNode[] {
    const { node, descriptions, nodes: previous } = host
    let width: number, height: number
    const sh = node.sharedHandle
    const backend = sh ? node.sharedBackend : undefined
    if (sh && !node.directViewportOwned && backend && !backend.disposed && !node.hasLocalBoundsOverride?.(backend.tickRevision ?? 0)) {
      const g = backend.chunkViews(soaHandleChunk(sh)).geoF32
      const gBase = soaHandleSlot(sh) * SOA_GEO_STRIDE
      width = g[gBase + HG_BOUNDS_W]
      height = g[gBase + HG_BOUNDS_H]
    } else {
      const b = node.bounds
      width = b.width
      height = b.height
    }
    const resized = host.inputWidth !== width || host.inputHeight !== height
    if (resized) {
      host.inputWidth = width
      host.inputHeight = height
    }
    const fresh = host.dirty || (resized && typeof accessibilityProp(node) === "function") || reread
    if (fresh) {
      host.dirty = false
      this.read(host)
    }
    if (!descriptions.length) return emptyNodes
    const visible = descriptions.length > 1 ? new Map<Key, number>() : undefined
    for (const item of descriptions) {
      if (geometry || resized || !item.placed) {
        item.bounds = this.interaction.accessibilityBounds(node, item.local, host.projection)
        item.placed = true
      }
      if (!item.bounds || !item.hasLabel) continue
      if (item.id === undefined) {
        let keys = this.keys.get(node)
        if (!keys) this.keys.set(node, keys = new Map())
        let id = keys.get(item.key)
        if (id === undefined) keys.set(item.key, id = ++this.nextId)
        item.id = id
      }
      if (visible?.has(item.key)) throw new Error("Accessible elements in one Rect must have unique keys.")
      visible?.set(item.key, item.id)
    }
    host.parent = this.containerParentId(node)
    const result: AccessibilityNode[] = []
    let changed = false
    for (const { id, bounds, fields, parentKey, hasLabel } of descriptions) {
      if (id === undefined || !bounds || !hasLabel) continue
      const old = previous[result.length]
      const focused = node === this.focused && (descriptions.length === 1 || fields.selected === true || fields.checked === true)
      const ownParent = parentKey !== undefined ? visible?.get(parentKey) : undefined
      const owner = ownParent ?? host.parent
      const parentId = owner === id ? undefined : owner
      if (!fresh && old?.id === id && old.focused === focused && old.parentId === parentId) {
        if (sameBox(old.bounds, bounds)) result.push(old)
        else { result.push({ ...old, bounds }); changed = true }
        continue
      }
      // Newly read fields belong to this publication. Later layout and focus changes copy the published value.
      const item = (fresh ? fields : { ...fields }) as MutableNode
      item.id = id
      item.bounds = bounds
      item.focused = focused
      const next = parentId === undefined ? item : { ...item, parentId }
      if (old && sameNode(old, next)) result.push(old)
      else { result.push(next); changed = true }
    }
    return changed || result.length !== previous.length ? result : previous
  }

  update(reread: boolean): void {
    this.dirty = this.focusDirty = false
    const order = this.interaction.focusSequence()
    const reordered = order !== this.order
    const hadContainers = this.containers > 0
    if (reordered) {
      const next = new Map<HostNode, HostSemantics>()
      for (const node of order) {
        let host = this.hosts.get(node)
        if (!host) {
          host = this.observe(node)
          this.queue(host)
        }
        host.order = next.size
        next.set(node, host)
      }
      for (const [node, host] of this.hosts) if (!next.has(node)) this.forget(host)
      this.hosts = next
      this.order = order
    }
    const focused = this.focusObservation.run(() => this.focus.focusedNode?.())
    if (this.focused !== focused) {
      const previous = this.focused && this.hosts.get(this.focused)
      const next = focused && this.hosts.get(focused)
      this.queue(previous)
      this.queue(next)
      this.focused = focused
    }
    const geometry = reread || this.geometryDirty
    // A batch can resize siblings in reverse write order. Description callbacks still follow host order.
    if (!geometry && this.pending.length > 1) {
      let sorted = true
      for (let i = 1; i < this.pending.length; i++) {
        if (this.pending[i].order < this.pending[i - 1].order) { sorted = false; break }
      }
      if (!sorted) this.pending.sort((a, b) => a.order - b.order)
    }
    const work = geometry ? this.hosts.values() : this.pending
    this.pending = []
    this.geometryDirty = false
    let reflow = reordered
    let containerTopologyChanged = reordered || this.checkParents
    this.checkParents = false
    let checkLive = reordered && this.liveRegions.size > 0
    let snapshot: AccessibilityNode[] | undefined
    for (const host of work) {
      if (reordered && !geometry && !this.hosts.has(host.node)) continue
      host.queued = false
      const previous = host.nodes
      const wasLive = host.live
      const nodes = this.project(host, reread, geometry)
      if (nodes === previous) continue
      checkLive ||= wasLive || host.live
      const container = containerId(nodes)
      if (container !== host.container) {
        this.containers += Number(container !== undefined) - Number(host.container !== undefined)
        host.container = container
        containerTopologyChanged = true
      }
      if (previous.length !== nodes.length || nodes.some((item, i) => previous[i].id !== item.id)) {
        for (const item of previous) this.entries.delete(item.id)
        for (const item of nodes) this.entries.set(item.id, host.node)
      }
      host.nodes = nodes
      reflow ||= nodes.length !== previous.length
      if (!reflow) {
        snapshot ??= this.published.slice()
        for (let i = 0; i < nodes.length; i++) snapshot[host.start + i] = nodes[i]
      }
    }
    if (containerTopologyChanged && (hadContainers || this.containers)) {
      for (const host of this.hosts.values()) {
        if (!host.nodes.length || host.parent === this.containerParentId(host.node)) continue
        const previous = host.nodes
        const nodes = this.project(host, false, false)
        if (nodes === previous) continue
        host.nodes = nodes
        if (!reflow) {
          snapshot ??= this.published.slice()
          for (let i = 0; i < nodes.length; i++) snapshot[host.start + i] = nodes[i]
        }
      }
    }
    if (reflow) {
      snapshot = []
      for (const host of this.hosts.values()) {
        host.start = snapshot.length
        for (const item of host.nodes) snapshot.push(item)
      }
    }
    if (snapshot) this.send(snapshot, reflow, checkLive)
  }

  perform(event: AccessibilityAction): boolean {
    const node = this.entries.get(event.id)
    if (!node || !this.interaction.focusAllowed(node)) return false
    const props = describe(node).find((props, index) => this.keys.get(node)?.get(props.key ?? index) === event.id)
    if (!props || !props.label.trim()) return false
    const bounds = this.interaction.accessibilityBounds(node, props.bounds)
    if (!bounds || (event.action === "press" && event.point && (!contains(bounds, event.point) || !this.interaction.containsHitAt(node, event.point)))) return false
    if (event.action === "focus") return canFocus(props) && (this.focus.focusNode?.(node) ?? false)
    if (props.disabled) return false
    if (event.action === "press" && props.onPress) {
      props.onPress()
      return true
    }
    if ((event.action === "expand" || event.action === "collapse") && props.expanded !== undefined) {
      const wantExpanded = event.action === "expand"
      if (props.onExpand) {
        if (props.expanded !== wantExpanded) props.onExpand(wantExpanded)
        return true
      }
      if (props.onPress) {
        if (props.expanded !== wantExpanded) props.onPress()
        return true
      }
    }
    if (event.action === "setValue" && props.onSetValue) {
      props.onSetValue(event.value)
      return true
    }
    if ((event.action === "increment" || event.action === "decrement") && props.onAdjust) {
      props.onAdjust(event.action === "increment" ? 1 : -1)
      return true
    }
    return false
  }

  clear(): void {
    this.entries.clear()
    this.liveRegions.clear()
    this.liveRegionsInitialized = false
    for (const host of this.hosts.values()) this.forget(host)
    this.hosts.clear()
    this.pending = []
    this.order = undefined
    this.focused = undefined
    this.focusObservation.clear()
    this.geometryDirty = true
    this.dirty = true
    this.focusDirty = false
    if (this.published.length) {
      this.published = emptyNodes
      this.publish(emptyNodes)
    }
  }

  private send(nodes: readonly AccessibilityNode[], compareOrder = true, checkLive = true): void {
    if (this.onAnnounce && (checkLive || !this.liveRegionsInitialized)) this.syncLiveRegions(nodes)
    const previous = this.published
    if (compareOrder && previous.length === nodes.length && previous.every((node, index) => node === nodes[index])) return
    this.published = nodes
    this.publish(nodes)
  }

  private syncLiveRegions(nodes: readonly AccessibilityNode[]): void {
    const activeIds = new Set<number>()
    const pending: LiveAnnouncement[] = []
    for (const node of nodes) {
      if (!node.liveRegion) continue
      const message = liveRegionMessage(node)
      if (!message) continue
      activeIds.add(node.id)
      const previous = this.liveRegions.get(node.id)
      if (previous !== message) {
        this.liveRegions.set(node.id, message)
        if (this.liveRegionsInitialized) {
          pending.push({ message, politeness: node.liveRegion })
        }
      }
    }
    for (const id of this.liveRegions.keys()) {
      if (!activeIds.has(id)) this.liveRegions.delete(id)
    }
    this.liveRegionsInitialized = true
    if (this.onAnnounce) {
      for (const item of pending) this.onAnnounce(item.message, item.politeness)
    }
  }
}
