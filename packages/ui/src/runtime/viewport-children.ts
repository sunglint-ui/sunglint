import { append, attachHost, currentTree, withTreeContext } from "./fine-slots"
import { createHost } from "./host-props"
import { createRoot, createSignal, getOwner, onCleanup, type Accessor } from "./reactive"
import type { Child, HostNode } from "./tree-nodes"
import { createSpec, type Key } from "./views"

interface WindowPosition {
  readonly key: Key
  readonly index: number
}

interface ViewportChildren<T, Renderer, Data> {
  itemKey(host: HostNode): Key | undefined
  project(items: readonly T[], renderer: Renderer, positions: readonly WindowPosition[], kind: "col" | "row"):
    ReadonlyMap<Key, { host: HostNode; data: Data }>
}

/** Own one host per requested position, including empty and multi-root items. Publish after every setup succeeds. */
export function createViewportChildren<T, Renderer, Data>(
  node: HostNode,
  setup: (render: Renderer, item: T, key: Key, index: number, readIndex: Accessor<number>) => { child: Child; data: Data },
): ViewportChildren<T, Renderer, Data> {
  const tree = currentTree()
  interface MountedRow {
    readonly item: T
    readonly host: HostNode
    readonly data: Data
    readonly dispose: () => void
    readonly fragment: boolean
    readonly setIndex: (index: number) => void
  }
  function release(row: MountedRow): void {
    row.dispose()
    tree.cleanupHostTree(row.host)
  }
  let renderer: Renderer | undefined
  let mounted = new Map<Key, MountedRow>()
  let scratch = new Map<Key, MountedRow>()
  const owner = getOwner()
  const keys = new Map<HostNode, Key>()

  function project(data: readonly T[], render: Renderer, positions: readonly WindowPosition[], kind: "col" | "row") {
    return tree.withViewportMount(node, () => withTreeContext(tree, node.overlay, () => {
      function update(row: MountedRow, index: number): void {
        if (row.fragment && row.host.spec.kind !== kind) {
          row.host.spec = createSpec(kind, { ...row.host.spec.props })
          tree.layoutCache.invalidate(row.host)
        }
        row.setIndex(index)
        if (row.host.owner !== node) attachHost(node, row.host)
      }
      const sameRenderer = renderer === render
      const previousHosts = node.children
      // With repeated concrete hosts, the same host sequence can have a different logical key order.
      const sameWindow = sameRenderer && keys.size === mounted.size && previousHosts === node.layoutChildren &&
        positions.length === previousHosts.length && positions.every(({ key, index }, i) => {
          const row = mounted.get(key)
          return row && row.host === previousHosts[i] && Object.is(row.item, data[index])
        })
      if (sameWindow) {
        for (const { key, index } of positions) update(mounted.get(key)!, index)
        return mounted
      }
      const hosts: HostNode[] = []
      try {
        for (const { key, index } of positions) {
          const item = data[index]
          let row = sameRenderer ? mounted.get(key) : undefined
          if (!row || !Object.is(row.item, item)) {
            row = createRoot(dispose => {
              const [getIndex, setIndex] = createSignal(index)
              const { child, data: rowData } = setup(render, item, key, index, getIndex)
              if (child && typeof child === "object" && "kind" in child && child.kind === "host") {
                return { dispose, host: child, fragment: false, setIndex, item, data: rowData }
              }
              const host = createHost(kind)
              try {
                append(host, child)
              } catch (error) {
                tree.cleanupHostTree(host)
                throw error
              }
              return { dispose, host, fragment: true, setIndex, item, data: rowData }
            }, owner)
          }
          scratch.set(key, row)
          hosts.push(row.host)
        }
      } catch (error) {
        for (const [key, row] of scratch) if (mounted.get(key) !== row) release(row)
        scratch.clear()
        throw error
      }
      for (const { key, index } of positions) update(scratch.get(key)!, index)
      for (const [key, row] of mounted) if (scratch.get(key) !== row) release(row)
      mounted.clear()
      const previous = mounted
      mounted = scratch
      scratch = previous
      renderer = render
      keys.clear()
      for (let i = 0; i < hosts.length; i++) keys.set(hosts[i], positions[i].key)
      node.children = node.layoutChildren = hosts
      return mounted
    }))
  }
  onCleanup(() => {
    for (const row of mounted.values()) release(row)
    mounted.clear()
    keys.clear()
  })
  return { project, itemKey: (host: HostNode) => keys.get(host) }
}
