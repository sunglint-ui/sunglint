import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createShaderStudioDesktopApp } from "@sunglint/example-shader-studio/web"
import { SHADER_STUDIO_PAINTS } from "../../../examples/shader-studio/src/shaders"

// Counterexample: the homepage opened over http from another device said
// "Unable to start Markdown Studio. WebGPU adapter unavailable." on a WebGL2-capable browser.
test("every simulator canvas mounts with the shared options, which fall back to WebGL2", () => {
  const source = readFileSync(new URL("../../src/desktop-simulator/simulator.tsx", import.meta.url), "utf8")
  const mounts = source.match(/\bmount\(/g)!.length
  const shared = source.match(/\.\.\.canvasOptions\b|^    canvasOptions,$/gm)!.length
  expect(mounts).toBeGreaterThan(0)
  expect(shared).toBe(mounts)
  expect(source).toMatch(/const canvasOptions = \{\s+backend: "auto",\s+webgl2: /)
})

test("Shader Studio supplies a WebGL2 program for each of its paint shaders", async () => {
  // A paint's ID hashes its WGSL, so an edited shader without regenerated programs fails here.
  const programs = await createShaderStudioDesktopApp().webgl2!()
  expect(Object.keys(programs.paints).sort()).toEqual(SHADER_STUDIO_PAINTS.map(paint => String(paint.id)).sort())
})
