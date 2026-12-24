import { expect, test } from "bun:test"
import { isSunglintSolidPluginRegistered, registerSunglintBuildPlugin, registerSunglintSolidPlugin } from "../src/bun-plugin.ts"

test("registerSunglintSolidPlugin and registerSunglintBuildPlugin are strictly idempotent within an isolate", async () => {
  const sym = Symbol.for("sunglint.solid.bunPluginRegistered")
  const g = globalThis as Record<PropertyKey, unknown>
  const previousFlag = g[sym]
  try {
    // First registration on a fresh guard registers once (using a non-matching filter so it does not affect test loaders).
    delete g[sym]
    expect(isSunglintSolidPluginRegistered()).toBe(false)
    expect(registerSunglintSolidPlugin({ filter: /^$a/ })).toBe(true)
    expect(isSunglintSolidPluginRegistered()).toBe(true)

    // Repeated registrations (sync or async build plugin) in the same isolate MUST be no-ops.
    expect(registerSunglintSolidPlugin({ filter: /^$a/ })).toBe(false)
    expect(await registerSunglintBuildPlugin()).toBe(false)
  } finally {
    if (previousFlag === undefined) delete g[sym]
    else g[sym] = previousFlag
  }
})
