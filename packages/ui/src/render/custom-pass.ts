export type CustomPassTopology =
  | "triangle-list"
  | "triangle-strip"
  | "line-list"
  | "line-strip"
  | "point-list"

import { hashShaderKey } from "./shader-paint"

export interface CustomPassShader {
  readonly id: number
  readonly name: string
  readonly wgsl: string
  readonly topology: CustomPassTopology
  readonly hasCompute: boolean
}

export interface CustomPassDrawConfig {
  /** Number of vertices to draw per instance (vertex-pulling from storage buffers or procedural). */
  readonly vertexCount: number
  /** Number of instances to draw. Defaults to 1. */
  readonly instanceCount?: number
  /** Optional storage buffer ID bound at `@group(0) @binding(1)` (`var<uniform>`). */
  readonly uniformBuffer?: number
  /** Optional storage buffer ID bound at `@group(0) @binding(2)` (`var<storage, read>`). */
  readonly data0?: number
  /** Optional storage buffer ID bound at `@group(0) @binding(3)` (`var<storage, read>`). */
  readonly data1?: number
  /** Optional storage buffer ID bound at `@group(0) @binding(4)` (`var<storage, read_write>`). */
  readonly rwData?: number
  /** Compute dispatch workgroup counts `[x, y, z]` when the shader defines `@compute fn cs`. */
  readonly workgroups?: readonly [number, number, number]
  /** Optional `[params0, params1]` floats delivered in `PassViewport` (`@group(0) @binding(0)`). */
  readonly params?: readonly [number, number]
  /**
   * When true, the backend dispatches `@compute fn cs` once after `createCustomPass` or `updateCustomPass` and
   * skips redundant compute dispatches on subsequent frames (e.g. crosshair moves or unrelated UI repaints).
   */
  readonly computeOnUpdate?: boolean
}

export interface CustomPassDefinition {
  readonly name: string
  readonly wgsl: string
  readonly topology?: CustomPassTopology
  readonly hasCompute?: boolean
}

const topologyCodes: Record<CustomPassTopology, number> = {
  "triangle-list": 0,
  "triangle-strip": 1,
  "line-list": 2,
  "line-strip": 3,
  "point-list": 4,
}

export function customPassTopologyCode(topology: CustomPassTopology): number {
  return topologyCodes[topology]
}

const paramScratch = new ArrayBuffer(8)
const paramFloats = new Float32Array(paramScratch)
const paramWords = new Uint32Array(paramScratch)

/** Packs a `CustomPassDrawConfig` into the 12-word binary layout shared by Metal and D3D12 backends. */
export function packCustomPassConfig(config: CustomPassDrawConfig, target = new Uint32Array(12)): Uint32Array {
  const workgroups = config.workgroups
  const params = config.params
  paramFloats[0] = params ? params[0] : 0
  paramFloats[1] = params ? params[1] : 0
  target[0] = config.vertexCount >>> 0
  target[1] = Math.max(1, config.instanceCount ?? 1) >>> 0
  target[2] = (config.uniformBuffer ?? 0) >>> 0
  target[3] = (config.data0 ?? 0) >>> 0
  target[4] = (config.data1 ?? 0) >>> 0
  target[5] = (config.rwData ?? 0) >>> 0
  target[6] = workgroups ? workgroups[0] >>> 0 : 0
  target[7] = workgroups ? workgroups[1] >>> 0 : 0
  target[8] = workgroups ? workgroups[2] >>> 0 : 0
  target[9] = paramWords[0]!
  target[10] = paramWords[1]!
  if (target.length > 11) target[11] = config.computeOnUpdate ? 1 : 0
  return target
}

/**
 * Defines a portable WGSL custom GPU pass compiled at runtime on WebGPU, macOS Metal (via embedded Naga),
 * and Windows D3D12 (via embedded Naga).
 *
 * Standardized `@group(0)` binding contract:
 * - `@binding(0) var<uniform>`: `PassViewport` (`origin.xy, size.xy, scale, time, params0, params1`)
 * - `@binding(1) var<uniform>`: optional user uniform buffer (`config.uniformBuffer`)
 * - `@binding(2) var<storage, read>`: optional read-only storage buffer (`config.data0`)
 * - `@binding(3) var<storage, read>`: optional read-only storage buffer (`config.data1`)
 * - `@binding(4) var<storage, read_write>`: optional read-write storage buffer (`config.rwData`)
 *
 * Entry points: required `@vertex fn vs`, `@fragment fn fs`, and optional `@compute fn cs`.
 */
export function defineCustomPass(definition: CustomPassDefinition): CustomPassShader {
  const topology = definition.topology ?? "triangle-list"
  const id = hashShaderKey(definition.name + "\0" + topology + "\0" + definition.wgsl)
  const hasCompute = definition.hasCompute ?? /@compute\b/.test(definition.wgsl)
  return {
    id,
    name: definition.name,
    wgsl: definition.wgsl,
    topology,
    hasCompute,
  }
}
