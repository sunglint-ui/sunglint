import { KeyedSources } from "./reactive"
import type { HostNode } from "./tree-nodes"
import type { ContainerProps, ScrollSpecProps } from "./views"

type Inputs = Pick<ContainerProps, "stickyOffset" | "contentOffset" | "pointerEvents"> & Pick<ScrollSpecProps, "bounces">
export type HostInput = keyof Inputs
const sources = new WeakMap<HostNode, KeyedSources<HostInput, Inputs[HostInput]>>()

/** The mounted consumer subscribes to a spec field and to any signals its value reads. */
export function readHostInput<K extends HostInput>(node: HostNode, key: K): Inputs[K] {
  let fields = sources.get(node)
  if (!fields) sources.set(node, fields = new KeyedSources())
  const props: Inputs = node.spec.props
  return fields.read(key, field => props[field]) as Inputs[K]
}

/** A write to an unobserved field has no retained work. A later mount reads the current spec. */
export function publishHostInput(node: HostNode, key: HostInput): void {
  const props: Inputs = node.spec.props
  sources.get(node)?.update(key, field => props[field])
}
