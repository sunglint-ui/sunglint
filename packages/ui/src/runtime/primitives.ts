import { themeScopeOf, type ContextScope } from "./context"
import { currentTree } from "./fine-tree"
import type { GeometryOptions, ViewGeometry } from "./geometry"
import { createRenderEffect, onCleanup, signal, untracked, type Accessor } from "./reactive"
import type { OverlayAnchor } from "./views"

/**
 * Register host metadata (a window, menu, shortcut set) for the current owner and release it when the owner is
 * disposed. `update` re-runs whenever a signal it reads changes, so declare options as reactive props.
 */
export function createHostBinding(update: (owner: object, context?: ContextScope) => void, remove: (owner: object) => void): void {
  const owner = {}
  const scope = themeScopeOf()
  createRenderEffect(() => update(owner, scope))
  onCleanup(() => untracked(() => remove(owner)))
}

/**
 * Read the anchored view's latest geometry in this scene. `anchor` and `options` may be accessors when they change
 * over the owner's lifetime.
 */
export function createGeometry(
  anchor: OverlayAnchor | undefined | Accessor<OverlayAnchor | undefined>,
  options?: GeometryOptions | Accessor<GeometryOptions | undefined>,
): Accessor<ViewGeometry | undefined> {
  const tree = currentTree()
  const output = signal<ViewGeometry | undefined>(undefined)
  createRenderEffect(() => {
    const resolvedAnchor = typeof anchor === "function" ? anchor() : anchor
    const resolvedOptions = typeof options === "function" ? options() : options
    tree.geometry.bind(output, resolvedAnchor, resolvedOptions)
  })
  onCleanup(() => {
    tree.geometry.release(output)
    output.set(undefined)
  })
  return output.get
}
