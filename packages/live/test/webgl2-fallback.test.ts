import { expect, test } from "bun:test"
import shaders from "@sunglint/web/webgl2-shaders"
import { liveWebGl2Source } from "../src/web"

// Counterexample: an element nobody configured reported "WebGPU adapter unavailable." instead of using WebGL2.
test("an unconfigured <sunglint-live> element still has WebGL2 programs", async () => {
  const source = liveWebGl2Source()
  expect(typeof source).toBe("function")
  expect(await (source as () => Promise<unknown>)()).toBe(shaders)
})

test("programs supplied by the page win", () => {
  expect(liveWebGl2Source(shaders)).toBe(shaders)
})
