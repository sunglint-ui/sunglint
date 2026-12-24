import type { NativeTextAddon } from "../src/gpu/addon"

/** N-API methods are non-enumerable and read-only. Inherit every unobserved method,
 * including new layout and batch entry points, without mutating the shared addon. */
export function instrumentTextAddon(addon: NativeTextAddon, overrides: Partial<NativeTextAddon>): NativeTextAddon {
  return Object.create(addon, Object.getOwnPropertyDescriptors(overrides))
}
