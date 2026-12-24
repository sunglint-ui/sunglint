import { createLazyStackLayout, LazyListState, RowMeasurement, type LazyListSource } from "../layout/lazy-list"
import { currentTree } from "./fine-slots"
import { createHost, mountHost } from "./host-props"
import type { HostNode } from "./tree-nodes"
import { createViewportChildren } from "./viewport-children"
import type { LazyListProps } from "./views"

function createLazyListHost(seed: Record<string, unknown>): HostNode {
  seed.grow ??= 1
  const node = createHost("scroll", seed)
  const tree = currentTree()
  const props = seed as unknown as LazyListProps<unknown>
  const rows = createViewportChildren(node, (render: LazyListSource["renderItem"], item: unknown, key, index, getIndex) => {
    const measurement = new RowMeasurement(key, item, index)
    return { child: render(item, () => measurement.readIndex(getIndex)), data: measurement }
  })
  const state = new LazyListState(node, () => tree.invalidateLayout(node), rows.itemKey,
    (source, positions) => rows.project(source.items, source.renderItem, positions, props.axis === "horizontal" ? "row" : "col"))
  node.layoutProtocol = createLazyStackLayout(state, props)
  return node
}

const rowChildren = new Set(["children"])

export function LazyList<T>(props: LazyListProps<T>): HostNode {
  return mountHost(createLazyListHost, props, rowChildren)
}
