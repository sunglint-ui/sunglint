import { expect, test } from "bun:test"
import type { Color, PaintColor } from "@sunglint/ui"
import { vectorVertexFloats, type VectorMesh } from "@sunglint/ui/host"
import { parseVectorSvg, triangulateVector } from "@sunglint/ui/host/vector-mesh"
import { recordVector } from "../../ui/src/render/vector/canvas"
import { loadGpuAddon } from "./gpu-backend"

const { tessellateContours } = loadGpuAddon()

const literal = (color: PaintColor) => color as Color

function colorsAt(mesh: VectorMesh, width: number, height: number, x: number, y: number): number[][] {
  const colors: number[][] = []
  const px = (x + 0.41) * 2 / width - 1
  const py = 1 - (y + 0.57) * 2 / height
  const { vertices, indices } = mesh
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * vectorVertexFloats
    const b = indices[i + 1] * vectorVertexFloats
    const c = indices[i + 2] * vectorVertexFloats
    const ax = vertices[a] - vertices[c], ay = vertices[a + 1] - vertices[c + 1]
    const bx = vertices[b] - vertices[c], by = vertices[b + 1] - vertices[c + 1]
    const dx = px - vertices[c], dy = py - vertices[c + 1]
    const det = ax * by - ay * bx
    if (det === 0) continue
    const u = (dx * by - dy * bx) / det, v = (ax * dy - ay * dx) / det, w = 1 - u - v
    if (u <= 0 || v <= 0 || w <= 0) continue
    const [red, green, blue, alpha] = Array.from({ length: 4 }, (_, channel) => {
      const j = channel + 2
      return vertices[a + j] * u + vertices[b + j] * v + vertices[c + j] * w
    })
    colors.push([red * alpha, green * alpha, blue * alpha, alpha].map(value => Math.round(value * 255)))
  }
  return colors
}

test("fills use both winding rules and paint-time transforms", () => {
  const drawing = recordVector(16, 8, vector => {
    vector.beginPath()
    vector.rect(0, 0, 8, 8)
    vector.rect(2, 2, 4, 4)
    vector.save()
    vector.translate(8, 0)
    vector.fill("#0000ff", "nonzero")
    vector.restore()
    vector.fill("#ff000080", "evenodd")
  }, literal)
  const mesh = triangulateVector(drawing, 16, 8, tessellateContours)
  expect(colorsAt(mesh, 16, 8, 0, 0)).toEqual([[128, 0, 0, 128]])
  expect(colorsAt(mesh, 16, 8, 3, 3)).toEqual([])
  expect(colorsAt(mesh, 16, 8, 11, 3)).toEqual([[0, 0, 255, 255]])
})

test("tessellation inserts an intersection vertex for a self-crossing path", () => {
  const drawing = recordVector(8, 8, vector => {
    vector.moveTo(1, 1)
    vector.lineTo(7, 7)
    vector.lineTo(1, 7)
    vector.lineTo(7, 1)
    vector.closePath()
    vector.fill("#ffffff", "evenodd")
  }, literal)
  const mesh = triangulateVector(drawing, 8, 8, tessellateContours)
  expect(mesh.indices.length).toBe(6)
  expect(mesh.vertices.some((x, i) => i % vectorVertexFloats === 0 && x === 0 && mesh.vertices[i + 1] === 0)).toBe(true)
  expect(colorsAt(mesh, 8, 8, 4, 2)).toEqual([[255, 255, 255, 255]])
  expect(colorsAt(mesh, 8, 8, 1, 4)).toEqual([])
})

test("tessellation preserves a hole far from the origin", () => {
  const offset = 1e9
  const drawing = recordVector(8, 8, vector => {
    vector.rect(offset, offset, 8, 8)
    vector.rect(offset + 2, offset + 2, 4, 4)
    vector.translate(-offset, -offset)
    vector.fill("#ffffff", "evenodd")
  }, literal)
  const mesh = triangulateVector(drawing, 8, 8, tessellateContours)
  expect(colorsAt(mesh, 8, 8, 1, 1)).toEqual([[255, 255, 255, 255]])
  expect(colorsAt(mesh, 8, 8, 4, 4)).toEqual([])
})

test("stroke unions its segments and preserves cap and miter coverage", () => {
  const drawing = recordVector(16, 16, vector => {
    vector.moveTo(4, 4)
    vector.lineTo(12, 4)
    vector.lineTo(12, 12)
    vector.stroke("#ff000080", { width: 4, cap: "round" })
  }, literal)
  const mesh = triangulateVector(drawing, 16, 16, tessellateContours)
  expect(colorsAt(mesh, 16, 16, 3, 4)).toEqual([[128, 0, 0, 128]])
  expect(colorsAt(mesh, 16, 16, 10, 5)).toEqual([[128, 0, 0, 128]])
  expect(colorsAt(mesh, 16, 16, 13, 2)).toEqual([[128, 0, 0, 128]])
  expect(colorsAt(mesh, 16, 16, 0, 4)).toEqual([])
})

test("SVG resolves arcs, inherited paint, transforms, and viewBox letterboxing", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8" viewBox="10 20 8 8">
    <g transform="translate(10,20)" color="#f80">
      <path d="M4 1a3 3 0 1 1 0 6a3 3 0 1 1 0-6z M4 3a1 1 0 1 1 0 2a1 1 0 1 1 0-2z"
        style="fill: currentColor; fill-rule: evenodd"/>
    </g>
  </svg>`
  const drawing = parseVectorSvg(svg)
  if (!drawing) throw new Error("Expected SVG to use the vector renderer.")
  expect(drawing).toMatchObject({ width: 16, height: 8 })
  const mesh = triangulateVector(drawing, 32, 16, tessellateContours)
  expect(colorsAt(mesh, 32, 16, 16, 4)).toEqual([[255, 136, 0, 255]])
  expect(colorsAt(mesh, 32, 16, 15, 7)).toEqual([])
  expect(colorsAt(mesh, 32, 16, 1, 4)).toEqual([])
})

test("gradient triangles split at stops and interpolate straight color before premultiplying", () => {
  const drawing = recordVector(16, 8, vector => {
    vector.rect(0, 0, 16, 8)
    vector.fill({ from: [0, 0], to: [16, 0], stops: [[0, "#ff0000"], [.5, "#00ff0000"], [1, "#0000ff"]] })
  }, literal)
  const mesh = triangulateVector(drawing, 16, 8, tessellateContours)
  expect(mesh.indices.length).toBeGreaterThan(6)
  expect(colorsAt(mesh, 16, 8, 4, 3)).toEqual([[51, 63, 0, 114]])
  expect(colorsAt(mesh, 16, 8, 12, 3)).toEqual([[0, 63, 77, 141]])
})
