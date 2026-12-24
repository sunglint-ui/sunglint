import { createReactiveContext, getOwner, untracked, type Accessor, type Owner } from "./reactive"

/** Decides what a subtree may load and where its links go. Hosts provide one around content they did not write. */
export interface ResourcePolicy {
  /** Called before an image, poster or video source is resolved. A refused source is never requested or read. */
  allows(source: string | object): boolean
  /** Receives link activations instead of the platform opener. */
  openLink?(href: string): void
}

export const ResourcePolicyContext = createReactiveContext<ResourcePolicy | undefined>(undefined)

const policies = new WeakMap<object, ResourcePolicy>()
let used = false

/** The policy that nodes created now belong to. */
export function currentResourcePolicy(owner: Owner | undefined = getOwner()): ResourcePolicy | undefined {
  const read = owner?.context?.get(ResourcePolicyContext.id) as Accessor<ResourcePolicy | undefined> | undefined
  return read && untracked(read)
}

/** Remember the policy a host node was created under. Drawing and links look it up when they run, outside any owner. */
export function bindResourcePolicy(node: object, policy: ResourcePolicy): void {
  used = true
  policies.set(node, policy)
}

/** Scenes that never set a policy skip the lookup. */
export function resourcePolicyOf(node: object): ResourcePolicy | undefined {
  return used ? policies.get(node) : undefined
}
