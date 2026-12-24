/**
 * Axiom A2 (Monotonic Capability Lattice) runtime helpers.
 *
 * Computes exact initial capability masks for `HostSpec`s and widens `node.cap`
 * monotonically on every dynamic prop/style/class/spread/observer write (`C1` closure).
 * When a bound node newly acquires `CAP_GEOMETRY_OBS`, sets `SOA_FLAG_OBSERVE_BOUNDS`
 * directly in Rust Block A `TOPO_KIND_FLAGS` so `place()` emits `EVENT_BOUNDS_CHANGED`.
 */
import {
  CAP_CLICK, CAP_COLD_PAINT, CAP_GEOMETRY_OBS, CAP_HOVER, CAP_ISLAND, CAP_NONE, CAP_PRESENTATION,
  capOfHostKind, capOfHostPropKey, capOfStyleKey, type HostKind,
} from "../host-primitives"
import {
  HG_BOUNDS_W, HG_PAINT_H, SOA_FLAG_OBSERVE_BOUNDS, SOA_GEO_STRIDE, SOA_TOPO_STRIDE, TOPO_KIND_FLAGS,
  soaHandleChunk, soaHandleSlot,
} from "./soa-store"
import type { HostNode } from "./tree-nodes"
import type { HostSpec } from "./views"

export {
  CAP_CLICK, CAP_COLD_PAINT, CAP_GEOMETRY_OBS, CAP_HOVER, CAP_ISLAND, CAP_NONE, CAP_PRESENTATION,
  capOfHostKind, capOfHostPropKey, capOfStyleKey,
}

/** Internal runtime lifecycle bit: node has completed at least one layout placement. */
export const CAP_LAID_OUT = 1 << 6

export function hasNodeLaidOut(node: HostNode): boolean {
  return (node.cap & CAP_LAID_OUT) !== 0 || Boolean(node.sharedHandle)
}

function isHotSolidFillValue(v: unknown): boolean {
  if (v === undefined || typeof v === "string") return true
  if (typeof v === "object" && v !== null && "get" in v && typeof (v as { get?: unknown }).get === "function" && !("shader" in v)) {
    return true
  }
  return false
}

function isHotScalarRadiusValue(v: unknown): boolean {
  return v === undefined || typeof v === "number"
}

export function capOfStyleValue(field: string, value: unknown): number {
  if (value === undefined) return CAP_NONE
  if (field === "fill") return isHotSolidFillValue(value) ? CAP_NONE : CAP_COLD_PAINT
  if (field === "radius") return isHotScalarRadiusValue(value) ? CAP_NONE : CAP_COLD_PAINT
  return capOfStyleKey(field, false)
}

export function capOfStyleObject(style: unknown): number {
  if (!style || typeof style !== "object") return CAP_NONE
  let cap = CAP_NONE
  const rec = style as Record<string, unknown>
  for (const key in rec) {
    const val = rec[key]
    if (val !== undefined) cap |= capOfStyleValue(key, val)
  }
  return cap
}

export function capOfPropWrite(kind: HostKind, key: string, value: unknown): number {
  if (value === undefined) return CAP_NONE
  if (key === "style") return capOfStyleObject(value)
  return capOfHostPropKey(kind, key)
}

export function capOfHostSpec(spec: HostSpec): number {
  let cap = capOfHostKind(spec.kind)
  const props = spec.props as Record<string, unknown>
  for (const key in props) {
    const val = props[key]
    if (val !== undefined) {
      cap |= capOfPropWrite(spec.kind, key, val)
    }
  }
  return cap
}

/**
 * Sync `SOA_FLAG_OBSERVE_BOUNDS` in Rust Block A `TOPO_KIND_FLAGS` when a live handle
 * carries `CAP_GEOMETRY_OBS`.
 */
export function syncObserveBoundsFlag(node: HostNode): void {
  if ((node.cap & CAP_GEOMETRY_OBS) === 0) return
  const h = node.sharedHandle
  const backend = node.sharedBackend
  if (!h || !backend || backend.disposed) return
  const views = backend.chunkViews(soaHandleChunk(h))
  const slot = soaHandleSlot(h)
  const idx = slot * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS
  if ((views.topo[idx] & SOA_FLAG_OBSERVE_BOUNDS) === 0) {
    views.topo[idx] = (views.topo[idx] | SOA_FLAG_OBSERVE_BOUNDS) >>> 0
    if (node.mirroredWidth === undefined) {
      const gBase = slot * SOA_GEO_STRIDE
      node.mirroredWidth = views.geoF32[gBase + HG_BOUNDS_W]
      node.mirroredPaintHeight = views.geoF32[gBase + HG_PAINT_H]
    }
  }
}

/**
 * Monotonically widen `node.cap |= addCap` (Axiom A2).
 * Never drops bits; immediately updates Block A `SOA_FLAG_OBSERVE_BOUNDS` if newly acquired.
 */
export function widenHostCapability(node: HostNode, addCap: number): void {
  if (addCap === 0) return
  const prev = node.cap
  const next = prev | addCap
  if (next === prev) return
  node.cap = next
  if ((prev & CAP_GEOMETRY_OBS) === 0 && (next & CAP_GEOMETRY_OBS) !== 0) {
    syncObserveBoundsFlag(node)
  }
}
