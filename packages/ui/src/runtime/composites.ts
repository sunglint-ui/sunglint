import {
  currentOverlay, currentTree, insert, mountHost, setHostProp, Show, withTreeContext,
  type FineTree,
} from "./fine-tree"
import {
  createMemo, createRenderEffect, createRoot, getOwner, mergeProps, onCleanup, splitProps, untracked,
} from "./reactive"
import { mergeAppearanceField, unpackClassValue } from "./class-token"
import { themeScopeOf } from "./context"
import { colorTransitionOf } from "./transition"
import { createHostNode, type Child, type OverlayNode } from "./tree-nodes"
import {
  createSpec, type BoxStyle, type CollapseProps, type ContainerProps, type OverlayProps,
} from "./views"
import type { ViewTransitionProp } from "./transition"

// ---------------------------------------------------------------------------
// Overlay
// ---------------------------------------------------------------------------

/** Overlay props the overlay manager reads straight from `node.spec.props`. */
const overlaySpecKeys = [
  "placement", "width", "maxHeight", "fill", "margin", "style", "interactive", "modal", "backdrop", "backdropClass",
  "clipToContent", "dismissOnBackdrop", "dismissOnEscape", "dismissOnBlur", "onDismiss", "onKeyDown", "onContextMenu",
  "transition", "transform", "opacity", "layoutId", "layoutTransition",
] as const

const overlayPropKeys = [
  "placement", "fill", "margin", "clipToContent", "interactive", "modal", "dismissOnBackdrop", "dismissOnEscape", "dismissOnBlur",
  "onDismiss", "onKeyDown", "onContextMenu",
] as const

function panelColorTransition(transition: OverlayProps["transition"]): OverlayProps["transition"] {
  const colors = colorTransitionOf(transition)
  return colors ? { colors } : undefined
}

function readOverlayClassProps(props: OverlayProps): Record<string, unknown> {
  const raw = props.class ?? props.className
  return raw !== undefined ? unpackClassValue(raw, false, props.vars) : {}
}

function resolveOverlayField<T>(
  classProps: Record<string, unknown>,
  field: "style" | "transition",
  explicit: T | undefined,
): T | undefined {
  if (!classProps[field]) return explicit
  if (!explicit) return classProps[field] as T
  const merged: Record<string, unknown> = { [field]: classProps[field] }
  mergeAppearanceField(merged, field, explicit)
  return merged[field] as T
}

function readOverlayBackdropStyle(props: OverlayProps): BoxStyle | undefined {
  const cls = props.backdropClass !== undefined ? unpackClassValue(props.backdropClass, false, props.vars) : undefined
  const clsStyle = cls?.style as BoxStyle | undefined
  if (props.backdrop === undefined) return clsStyle
  if (!clsStyle) return { fill: props.backdrop }
  if (clsStyle.fill !== undefined) return clsStyle
  return { fill: props.backdrop, ...clsStyle }
}

function mountOverlay(tree: FineTree, props: OverlayProps): OverlayNode {
  const themeScope = themeScopeOf()
  const readResolved = () => {
    const cls = readOverlayClassProps(props)
    const width = props.width ?? (typeof cls.width === "number" ? cls.width : undefined)
    const height = cls.height as ContainerProps["height"] | undefined
    const maxHeight = props.maxHeight ?? (typeof cls.maxHeight === "number" ? cls.maxHeight : undefined)
    const style = resolveOverlayField(cls, "style", props.style)
    const opacity = props.opacity ?? (cls.opacity as OverlayProps["opacity"])
    const transform = props.transform ?? (cls.transform as OverlayProps["transform"])
    const transition = resolveOverlayField(cls, "transition", props.transition)
    const padding = cls.padding as ContainerProps["padding"] | undefined
    const gap = cls.gap as ContainerProps["gap"] | undefined
    return { width, height, maxHeight, style, opacity, transform, transition, padding, gap }
  }

  const initial = untracked(() => {
    const read: Record<string, unknown> = {}
    for (const key of overlaySpecKeys) read[key] = (props as unknown as Record<string, unknown>)[key]
    const resolved = readResolved()
    read.width = resolved.width
    read.maxHeight = resolved.maxHeight
    read.style = resolved.style
    read.opacity = resolved.opacity
    read.transform = resolved.transform
    read.transition = resolved.transition
    return {
      spec: read as unknown as OverlayProps,
      height: resolved.height,
      padding: resolved.padding,
      gap: resolved.gap,
    }
  })

  const root = createHostNode(createSpec("col", {
    width: initial.spec.width,
    height: initial.height,
    padding: initial.padding,
    gap: initial.gap,
    transition: initial.spec.transition,
    transform: initial.spec.transform,
    opacity: initial.spec.opacity,
    layoutId: initial.spec.layoutId,
    layoutTransition: initial.spec.layoutTransition,
  }), undefined, themeScope)
  const panel = createHostNode(createSpec("rect", {
    style: initial.spec.style,
    transition: panelColorTransition(initial.spec.transition),
  }), undefined, themeScope)
  const shade = createHostNode(
    createSpec("rect", {
      sizing: "matchParent",
      pointerEvents: "none",
      accessibility: false,
      style: untracked(() => readOverlayBackdropStyle(props)),
    }),
    undefined,
    themeScope,
  )
  const node: OverlayNode = {
    kind: "overlay",
    spec: { kind: "overlay", props: { ...initial.spec, open: true } },
    root,
    panel,
    backdrop: shade,
    children: [root, panel, shade],
    parent: currentOverlay(),
  }
  root.overlay = panel.overlay = shade.overlay = node
  root.owner = panel.owner = shade.owner = node
  for (const host of [root, panel, shade]) tree.dirtyPaint.add(host)
  tree.syncTransition(root, node.spec.props)
  tree.overlays.add(node)
  tree.invalidateLayout(node)

  const spec = node.spec.props as unknown as Record<string, unknown>
  const isReactive = (key: string): boolean => Boolean(Object.getOwnPropertyDescriptor(props, key)?.get)
  const hasClass = "class" in props || "className" in props
  const refresh = (relayout: boolean) => {
    if (relayout) tree.invalidateLayout(node)
    tree.markOverlaysDirty()
  }
  const sync = (key: string, relayout: boolean) => {
    if (!isReactive(key)) return
    createRenderEffect(() => {
      const value = (props as unknown as Record<string, unknown>)[key]
      if (Object.is(spec[key], value)) return
      spec[key] = value
      refresh(relayout)
    })
  }
  for (const key of overlayPropKeys) sync(key, key === "fill" || key === "margin" || key === "clipToContent")
  if (hasClass || isReactive("width") || isReactive("maxHeight") || isReactive("style") ||
      isReactive("transition") || isReactive("transform") || isReactive("opacity")) {
    let firstRun = true
    let prevHeight = initial.height
    let prevPadding = initial.padding
    let prevGap = initial.gap
    createRenderEffect(() => {
      const resolved = readResolved()
      if (firstRun) {
        firstRun = false
        return
      }
      let relayout = false
      let dirty = false
      if (!Object.is(spec.width, resolved.width)) {
        spec.width = resolved.width
        setHostProp(root, "width", resolved.width, tree)
        relayout = dirty = true
      }
      if (!Object.is(prevHeight, resolved.height)) {
        prevHeight = resolved.height
        setHostProp(root, "height", resolved.height, tree)
        relayout = dirty = true
      }
      if (!Object.is(spec.maxHeight, resolved.maxHeight)) {
        spec.maxHeight = resolved.maxHeight
        relayout = dirty = true
      }
      if (!Object.is(prevPadding, resolved.padding)) {
        prevPadding = resolved.padding
        setHostProp(root, "padding", resolved.padding, tree)
        relayout = dirty = true
      }
      if (!Object.is(prevGap, resolved.gap)) {
        prevGap = resolved.gap
        setHostProp(root, "gap", resolved.gap, tree)
        relayout = dirty = true
      }
      if (!Object.is(spec.transition, resolved.transition)) {
        spec.transition = resolved.transition
        setHostProp(root, "transition", resolved.transition, tree)
        setHostProp(panel, "transition", panelColorTransition(resolved.transition), tree)
        dirty = true
      }
      if (!Object.is(spec.transform, resolved.transform)) {
        spec.transform = resolved.transform
        setHostProp(root, "transform", resolved.transform, tree)
        dirty = true
      }
      if (!Object.is(spec.opacity, resolved.opacity)) {
        spec.opacity = resolved.opacity
        setHostProp(root, "opacity", resolved.opacity, tree)
      }
      if (!Object.is(spec.style, resolved.style)) {
        spec.style = resolved.style
        setHostProp(panel, "style", resolved.style, tree)
        dirty = true
      }
      if (dirty) refresh(relayout)
    })
  }
  if (isReactive("layoutId") || isReactive("layoutTransition")) {
    let firstLayoutRun = true
    createRenderEffect(() => {
      const nextLayoutId = props.layoutId
      const nextLayoutTransition = props.layoutTransition
      if (firstLayoutRun) {
        firstLayoutRun = false
        return
      }
      let changed = false
      if (!Object.is(spec.layoutId, nextLayoutId)) {
        spec.layoutId = nextLayoutId
        setHostProp(root, "layoutId", nextLayoutId, tree)
        changed = true
      }
      if (!Object.is(spec.layoutTransition, nextLayoutTransition)) {
        spec.layoutTransition = nextLayoutTransition
        setHostProp(root, "layoutTransition", nextLayoutTransition, tree)
        changed = true
      }
      if (changed) refresh(false)
    })
  }
  if (isReactive("backdrop") || isReactive("backdropClass") || isReactive("vars")) {
    let firstBackdropRun = true
    createRenderEffect(() => {
      const nextBackdropStyle = readOverlayBackdropStyle(props)
      if (firstBackdropRun) {
        firstBackdropRun = false
        return
      }
      setHostProp(shade, "style", nextBackdropStyle, tree)
      refresh(false)
    })
  }

  withTreeContext(tree, node, () => {
    if ("children" in props) insert(root, () => props.children)
  })
  return node
}

/**
 * A layer above the scene. Its children mount while `open` is true and stay until their exit transition ends, so
 * closing animates out and reopening during the exit restores the same panel.
 */
export function Overlay(props: OverlayProps): Child {
  const tree = currentTree()
  const parentOwner = getOwner()
  const outer = currentOverlay()

  interface Mounted {
    node: OverlayNode
    dispose: () => void
    closed: boolean
  }
  let mounted: Mounted | undefined

  onCleanup(() => {
    const entry = mounted
    mounted = undefined
    if (!entry || entry.closed) return
    entry.closed = true
    entry.dispose()
    tree.cleanupOverlay(entry.node)
  })

  createRenderEffect(() => {
    const open = Boolean(props.open)
    if (open) {
      if (mounted && !mounted.closed) {
        if (mounted.node.exiting) tree.restoreOverlay(mounted.node)
        return
      }
      withTreeContext(tree, outer, () => {
        createRoot(dispose => {
          const entry: Mounted = { node: undefined as unknown as OverlayNode, dispose, closed: false }
          entry.node = mountOverlay(tree, props)
          mounted = entry
        }, parentOwner)
      })
      tree.markOverlaysDirty()
      return
    }
    const entry = mounted
    if (!entry || entry.closed || entry.node.exiting) return
    const release = () => {
      entry.closed = true
      if (mounted === entry) mounted = undefined
      entry.dispose()
    }
    tree.exitOrDispose(undefined, [entry.node.root], release, undefined, entry.node)
    tree.markOverlaysDirty()
  })

  return null
}

// ---------------------------------------------------------------------------
// Collapse
// ---------------------------------------------------------------------------

/** Mounts its children while `expanded`, growing and shrinking their height with the configured animation. */
export function Collapse(props: CollapseProps): Child {
  const [, layout] = splitProps(props, ["expanded", "animation", "children", "transition"])
  const transition = createMemo(() => {
    const base = { enter: { heightFactor: 0 }, animation: props.animation }
    if (!props.transition) return base
    const merged: Record<string, unknown> = { transition: props.transition }
    mergeAppearanceField(merged, "transition", base)
    return merged.transition as ViewTransitionProp
  })
  const body = mergeProps(layout, {
    get transition() { return transition() },
    get children() { return props.children },
  })
  return Show({
    get when() { return props.expanded },
    get children() { return mountHost("col", body) },
  })
}

