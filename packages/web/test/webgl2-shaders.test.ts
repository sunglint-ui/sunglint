import { expect, test } from "bun:test"
import { builtinBlurShader, builtinGlassShader } from "@sunglint/ui"
import shaders from "@sunglint/web/webgl2-shaders"

test("the shipped WebGL2 programs cover every built-in pass", () => {
  for (const program of [shaders.quad, shaders.composite, shaders.backdrop, shaders.backdropHorizontal]) {
    expect(program.vertex).toStartWith("#version 300 es")
    expect(program.fragment).toStartWith("#version 300 es")
  }
  expect(Object.keys(shaders.backdrops).map(Number).sort()).toEqual([builtinBlurShader.id, builtinGlassShader.id].sort())
})
