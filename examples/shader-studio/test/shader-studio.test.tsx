/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { CustomPassContext, quadPaintShader, quadRecordWords, type CustomPassHost } from "@sunglint/ui/host"
import { render } from "@sunglint/testing"
import { ShaderStudioApp } from "../src/app"
import {
  MAX_PARTICLES, SHADER_STUDIO_PAINTS, auroraShader, buildInitialParticles, particleFieldPass, rippleShader,
} from "../src/shaders"
import { runShaderTool } from "../../../packages/native/scripts/shader-tool.mjs"
import { createShaderStudioDesktopApp } from "../src/web"

describe("examples/shader-studio", () => {
  test("defines portable PaintShaders with valid uniform layouts and deterministic particle buffers", () => {
    expect(SHADER_STUDIO_PAINTS).toHaveLength(2)
    expect(auroraShader.usesTime).toBe(true)
    expect(rippleShader.usesTime).toBe(true)
    expect(particleFieldPass.hasCompute).toBe(true)
    expect(particleFieldPass.topology).toBe("triangle-list")

    // Verify full assembled quadPaintShader WGSL compiles cleanly through Naga for Metal, HLSL, and WebGL2
    const strides = Object.values(quadRecordWords).join(" ") + "\n"
    for (const shader of SHADER_STUDIO_PAINTS) {
      const assembled = quadPaintShader(shader)
      expect(assembled).toContain("preparePaint(")
      expect(assembled).toContain("fn shade(uv: vec2f)")
      expect(runShaderTool(strides + assembled, ["msl", "quad"], shader.name)).not.toBeEmpty()
      expect(runShaderTool(strides + assembled, ["hlsl", "quad"], shader.name)).not.toBeEmpty()
      const glsl = JSON.parse(runShaderTool(quadPaintShader(shader, true), ["webgl2"], shader.name))
      expect(glsl.fragment).toStartWith("#version 300 es")
    }

    const particles = buildInitialParticles(256)
    expect(particles.length).toBe(256 * 4)
    for (let i = 0; i < particles.length; i++) {
      expect(Number.isFinite(particles[i])).toBe(true)
    }
  })

  test("renders Shader Paint and Compute Custom Pass tabs, binds storage buffers, and releases GPU resources on unmount", () => {
    const createdBuffers: number[] = []
    const releasedBuffers: number[] = []
    const writes: { id: number; bytes: number }[] = []
    const updatedCounts: number[] = []
    let passCreated = 0
    let passReleased = 0
    let nextBufferId = 1

    const mockHost: CustomPassHost = {
      createStorageBuffer(byteLength) {
        const id = nextBufferId++
        createdBuffers.push(byteLength)
        return id
      },
      writeStorageBuffer(id, _offset, data) {
        writes.push({ id, bytes: data.byteLength })
      },
      releaseStorageBuffer(id) {
        releasedBuffers.push(id)
      },
      createCustomPass(_shader, config) {
        passCreated++
        updatedCounts.push(config.instanceCount ?? 1)
        return { passKind: particleFieldPass.id, resourceId: 1, hasCompute: true }
      },
      updateCustomPass(_handle, config) {
        updatedCounts.push(config.instanceCount ?? 1)
      },
      releaseCustomPass() {
        passReleased++
      },
      requestPresent() {},
    }

    const view = render(
      () => (
        <CustomPassContext.Provider value={{ get: () => mockHost }}>
          <ShaderStudioApp />
        </CustomPassContext.Provider>
      ),
      { size: { width: 960, height: 560 } },
    )
    try {
      // Allocated particle storage buffer (MAX_PARTICLES * 16 bytes) + 32-byte uniform buffer
      expect(createdBuffers).toEqual([MAX_PARTICLES * 16, 32])
      expect(passCreated).toBe(1)

      // Switch Shader Paint preset to Ripple
      expect(view.click(view.getByRole("button", { name: "Ripple" }))).toBe(true)
      expect(view.snapshot().some(n => n.label === "ripple.paint.wgsl")).toBe(true)

      // Switch to Compute Pass tab and verify particle count updates the custom pass instance count
      expect(view.click(view.getByRole("tab", { name: "Compute Pass" }))).toBe(true)
      expect(view.snapshot().some(n => n.label === "particle-field.custom-pass.wgsl")).toBe(true)

      // Compute pass must keep advancing on VSync even with zero pointer movement
      const uniformWritesBeforeIdle = writes.filter(w => w.id === 2).length
      view.advanceTime(16)
      view.advanceTime(16)
      view.advanceTime(16)
      const uniformWritesAfterIdle = writes.filter(w => w.id === 2).length
      expect(uniformWritesAfterIdle).toBeGreaterThanOrEqual(uniformWritesBeforeIdle + 3)

      expect(view.click(view.getByRole("button", { name: "4k" }))).toBe(true)
      view.advanceTime(16)
      expect(updatedCounts).toContain(4096)

      // Reset particles re-uploads the full particle buffer
      const writesBeforeReset = writes.length
      expect(view.click(view.getByRole("button", { name: "Reset Particles" }))).toBe(true)
      expect(writes.length).toBeGreaterThan(writesBeforeReset)

      // Pause stops VSync animation clock (0% GPU idle); Resume restarts continuous ticking
      expect(view.click(view.getByRole("button", { name: "Pause" }))).toBe(true)
      expect(view.getByRole("button", { name: "Resume" })).toBeDefined()
      const uniformWritesWhilePaused = writes.filter(w => w.id === 2).length
      view.advanceTime(16)
      view.advanceTime(16)
      expect(writes.filter(w => w.id === 2).length).toBe(uniformWritesWhilePaused)

      expect(view.click(view.getByRole("button", { name: "Resume" }))).toBe(true)
      const uniformWritesAfterResumeStart = writes.filter(w => w.id === 2).length
      view.advanceTime(16)
      view.advanceTime(16)
      expect(writes.filter(w => w.id === 2).length).toBeGreaterThanOrEqual(uniformWritesAfterResumeStart + 2)
    } finally {
      view.unmount()
    }

    expect(passReleased).toBe(1)
    expect(releasedBuffers).toEqual([1, 2])
  })

  test("exposes desktop simulator descriptor with registered PaintShaders", () => {
    const descriptor = createShaderStudioDesktopApp()
    expect(descriptor.id).toBe("shader-studio")
    expect(descriptor.shaders).toEqual(SHADER_STUDIO_PAINTS)
  })
})
