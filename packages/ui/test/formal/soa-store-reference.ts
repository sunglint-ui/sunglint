/**
 * Reference JS implementation of the Chunked Generational SoA Hot/Cold Scene Store.
 *
 * Production scenes run on Rust `sunglint-scene-core` (`NativeSceneCore` / `WasmSceneCore`);
 * this standalone reference is retained under `test/formal/` for differential and stress checks
 * in `soa-subtree-template.formal.test.ts`.
 */
import type { HostKind } from "../../src/host-primitives"
import { packColorU32, type RawColor } from "../../src/render/color"
import {
  encodeSoAHandle, HG_BOUNDS_H, HG_BOUNDS_W, HG_BOUNDS_X, HG_BOUNDS_Y, HG_CONTENT_H, HG_CONTENT_W, HG_MEASURED_H,
  HG_MEASURED_W, HG_NATURAL_H, HG_OPACITY, HG_PAINT_H, HG_SX, HG_SY, HL_FLEX_GROW, HL_FLEX_SHRINK, HL_GAP_CROSS,
  HL_GAP_MAIN, HL_HEIGHT, HL_LAYOUT_FLAGS, HL_MAX_H, HL_MAX_W, HL_MIN_H, HL_MIN_W, HL_PAD_BOTTOM, HL_PAD_LEFT,
  HL_PAD_RIGHT, HL_PAD_TOP, HL_RESERVED, HL_WIDTH, HOST_KIND_TO_SOA, HP_BORDER_COLOR, HP_BORDER_WIDTH,
  HP_FILL_COLOR, HP_PAINT_FLAGS, HP_RADIUS, HP_TEXT_COLOR, NULL_HANDLE, SOA_CHANNEL_LAYOUT, SOA_CHANNEL_PAINT,
  SOA_CHANNEL_TOPOLOGY, SOA_CHANNEL_TRANSFORM, SOA_CHUNK_BYTE_LENGTH, SOA_CHUNK_SIZE, SOA_DIRTY_LAYOUT, SOA_DIRTY_PAINT,
  SOA_DIRTY_SUBTREE_LAYOUT, SOA_DIRTY_SUBTREE_PAINT, SOA_DIRTY_SUBTREE_TOPOLOGY, SOA_DIRTY_SUBTREE_TRANSFORM,
  SOA_DIRTY_TEXT, SOA_DIRTY_TOPOLOGY, SOA_DIRTY_TRANSFORM, SOA_FLAG_CONTAINER, SOA_FLAG_HAS_COLD, SOA_FLAG_IN_FLOW,
  SOA_GEO_BYTE_OFFSET, SOA_GEO_STRIDE, SOA_KIND_COL, SOA_KIND_GRID, SOA_KIND_GRID_CELL, SOA_KIND_LAYERS,
  SOA_KIND_LAYOUT, SOA_KIND_PARAGRAPH, SOA_KIND_ROW, SOA_KIND_SCROLL, SOA_KIND_TEXT, SOA_LAYOUT_BYTE_OFFSET,
  SOA_LAYOUT_STRIDE, SOA_PAINT_BYTE_OFFSET, SOA_PAINT_HAS_BORDER, SOA_PAINT_HAS_FILL, SOA_PAINT_HAS_TEXT_COLOR,
  SOA_PAINT_IS_TEXT, SOA_PAINT_STRIDE, SOA_TO_HOST_KIND, SOA_TOPO_BYTE_OFFSET, SOA_TOPO_STRIDE, TOPO_COLD_SLOT,
  TOPO_DIRTY_MASK, TOPO_FIRST_CHILD, TOPO_KIND_FLAGS, TOPO_LAST_CHILD, TOPO_NEXT_SIBLING, TOPO_PARENT,
  TOPO_PREV_SIBLING, type CompiledSubtreeTemplate,
} from "../../src/runtime/soa-store"

/** Sparse cold attributes allocated only for nodes with advanced styling, effects, a11y, or custom hooks. */
export interface ColdSidecarEntry {
  hasShadow: boolean
  hasRing: boolean
  hasGradient: boolean
  hasSideBorders: boolean
  hasBackdropEffect: boolean
  hasPaintEffect: boolean
  hasCustomDraw: boolean
  hasCustomLayout: boolean
  hasAccessibility: boolean
  hasPointerHandlers: boolean
}

function emptyColdEntry(): ColdSidecarEntry {
  return {
    hasShadow: false,
    hasRing: false,
    hasGradient: false,
    hasSideBorders: false,
    hasBackdropEffect: false,
    hasPaintEffect: false,
    hasCustomDraw: false,
    hasCustomLayout: false,
    hasAccessibility: false,
    hasPointerHandlers: false,
  }
}

function isContainerKindCode(code: number): boolean {
  return code === SOA_KIND_COL || code === SOA_KIND_ROW || code === SOA_KIND_LAYERS ||
    code === SOA_KIND_GRID || code === SOA_KIND_GRID_CELL || code === SOA_KIND_LAYOUT || code === SOA_KIND_SCROLL
}

function numericDimension(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number.NaN
}

function resolveStaticPadding(props: Readonly<Record<string, unknown>> | undefined, out: Float32Array, base: number): void {
  if (!props) {
    out[base + HL_PAD_TOP] = 0
    out[base + HL_PAD_RIGHT] = 0
    out[base + HL_PAD_BOTTOM] = 0
    out[base + HL_PAD_LEFT] = 0
    return
  }
  const p = props.padding
  let top = 0, right = 0, bottom = 0, left = 0
  if (typeof p === "number" && Number.isFinite(p)) {
    top = right = bottom = left = p
  } else if (p && typeof p === "object") {
    const obj = p as Record<string, unknown>
    const x = typeof obj.x === "number" ? obj.x : 0
    const y = typeof obj.y === "number" ? obj.y : 0
    top = typeof obj.top === "number" ? obj.top : y
    right = typeof obj.right === "number" ? obj.right : x
    bottom = typeof obj.bottom === "number" ? obj.bottom : y
    left = typeof obj.left === "number" ? obj.left : x
  }
  if (typeof props.paddingX === "number") left = right = props.paddingX
  if (typeof props.paddingY === "number") top = bottom = props.paddingY
  if (typeof props.paddingTop === "number") top = props.paddingTop
  if (typeof props.paddingRight === "number") right = props.paddingRight
  if (typeof props.paddingBottom === "number") bottom = props.paddingBottom
  if (typeof props.paddingLeft === "number") left = props.paddingLeft
  out[base + HL_PAD_TOP] = top
  out[base + HL_PAD_RIGHT] = right
  out[base + HL_PAD_BOTTOM] = bottom
  out[base + HL_PAD_LEFT] = left
}

function tryPackLiteralColor(value: unknown): number | undefined {
  if (typeof value !== "string" || value.length === 0 || value.charCodeAt(0) !== 0x23) return undefined
  return packColorU32(value as RawColor)
}

/** One fixed 256-node chunk backed by a single contiguous 48 KiB ArrayBuffer. */
export class SoAChunk {
  readonly buffer: ArrayBuffer
  readonly topo: Uint32Array
  readonly layoutF32: Float32Array
  readonly layoutU32: Uint32Array
  readonly geoF32: Float32Array
  readonly paintU32: Uint32Array
  readonly paintF32: Float32Array
  readonly generations = new Uint8Array(SOA_CHUNK_SIZE)
  readonly nextGen = new Uint8Array(SOA_CHUNK_SIZE).fill(1)
  readonly dirtyBits = new Uint32Array(4 * 8)
  dirtyChannels = 0
  liveCount = 0
  bumpCursor = 0
  readonly freeSlots: number[] = []

  constructor(readonly id: number, allocateBuffer?: (byteLength: number) => ArrayBuffer) {
    const buf = allocateBuffer ? allocateBuffer(SOA_CHUNK_BYTE_LENGTH) : new ArrayBuffer(SOA_CHUNK_BYTE_LENGTH)
    this.buffer = buf
    this.topo = new Uint32Array(buf, SOA_TOPO_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_TOPO_STRIDE)
    this.layoutF32 = new Float32Array(buf, SOA_LAYOUT_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_LAYOUT_STRIDE)
    this.layoutU32 = new Uint32Array(buf, SOA_LAYOUT_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_LAYOUT_STRIDE)
    this.geoF32 = new Float32Array(buf, SOA_GEO_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_GEO_STRIDE)
    this.paintU32 = new Uint32Array(buf, SOA_PAINT_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_PAINT_STRIDE)
    this.paintF32 = new Float32Array(buf, SOA_PAINT_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_PAINT_STRIDE)
  }

  allocSlot(): number {
    if (this.freeSlots.length > 0) return this.freeSlots.pop()!
    if (this.bumpCursor < SOA_CHUNK_SIZE) return this.bumpCursor++
    return -1
  }
}

export class SoASceneStore {
  readonly chunks: SoAChunk[] = []
  private readonly nonFullChunks: number[] = []
  private readonly coldPool: (ColdSidecarEntry | undefined)[] = [undefined]
  private readonly freeColdSlots: number[] = []
  private liveNodes = 0
  private coldLiveCount = 0

  constructor(private readonly allocateBuffer?: (byteLength: number) => ArrayBuffer) {}

  get nodeCount(): number { return this.liveNodes }
  get chunkCount(): number { return this.chunks.length }
  get coldCount(): number { return this.coldLiveCount }

  isAlive(handle: number): boolean {
    if (handle === NULL_HANDLE) return false
    const chunkId = (handle >>> 16) & 0xffff
    if (chunkId >= this.chunks.length) return false
    const slot = (handle >>> 8) & 0xff
    const gen = handle & 0xff
    return gen !== 0 && this.chunks[chunkId].generations[slot] === gen
  }

  private resolveLive(handle: number): { chunk: SoAChunk; slot: number } | undefined {
    if (handle === NULL_HANDLE) return undefined
    const chunkId = (handle >>> 16) & 0xffff
    if (chunkId >= this.chunks.length) return undefined
    const chunk = this.chunks[chunkId]
    const slot = (handle >>> 8) & 0xff
    const gen = handle & 0xff
    if (gen === 0 || chunk.generations[slot] !== gen) return undefined
    return { chunk, slot }
  }

  private allocChunkSlot(): { chunk: SoAChunk; slot: number } {
    while (this.nonFullChunks.length > 0) {
      const id = this.nonFullChunks[this.nonFullChunks.length - 1]
      const chunk = this.chunks[id]
      const slot = chunk.allocSlot()
      if (slot >= 0) {
        if (chunk.liveCount + 1 >= SOA_CHUNK_SIZE) this.nonFullChunks.pop()
        return { chunk, slot }
      }
      this.nonFullChunks.pop()
    }
    const id = this.chunks.length
    if (id >= 0xffff) throw new RangeError("SoASceneStore exceeded maximum chunk capacity (65,535 chunks).")
    const chunk = new SoAChunk(id, this.allocateBuffer)
    this.chunks.push(chunk)
    this.nonFullChunks.push(id)
    const slot = chunk.allocSlot()
    return { chunk, slot }
  }

  allocNode(kind: HostKind, extraFlags = 0): number {
    const { chunk, slot } = this.allocChunkSlot()
    const gen = chunk.nextGen[slot]
    chunk.generations[slot] = gen
    chunk.liveCount++
    this.liveNodes++

    const code = HOST_KIND_TO_SOA[kind]
    const tBase = slot * SOA_TOPO_STRIDE
    const topo = chunk.topo
    topo[tBase + TOPO_PARENT] = NULL_HANDLE
    topo[tBase + TOPO_FIRST_CHILD] = NULL_HANDLE
    topo[tBase + TOPO_LAST_CHILD] = NULL_HANDLE
    topo[tBase + TOPO_PREV_SIBLING] = NULL_HANDLE
    topo[tBase + TOPO_NEXT_SIBLING] = NULL_HANDLE
    topo[tBase + TOPO_KIND_FLAGS] = (code | SOA_FLAG_IN_FLOW | (isContainerKindCode(code) ? SOA_FLAG_CONTAINER : 0) | extraFlags) >>> 0
    topo[tBase + TOPO_DIRTY_MASK] = 0
    topo[tBase + TOPO_COLD_SLOT] = 0

    const lBase = slot * SOA_LAYOUT_STRIDE
    const lf = chunk.layoutF32
    const lu = chunk.layoutU32
    lf[lBase + HL_WIDTH] = Number.NaN
    lf[lBase + HL_HEIGHT] = Number.NaN
    lf[lBase + HL_MIN_W] = Number.NaN
    lf[lBase + HL_MAX_W] = Number.NaN
    lf[lBase + HL_MIN_H] = Number.NaN
    lf[lBase + HL_MAX_H] = Number.NaN
    lf[lBase + HL_PAD_TOP] = 0
    lf[lBase + HL_PAD_RIGHT] = 0
    lf[lBase + HL_PAD_BOTTOM] = 0
    lf[lBase + HL_PAD_LEFT] = 0
    lf[lBase + HL_GAP_MAIN] = 0
    lf[lBase + HL_GAP_CROSS] = 0
    lf[lBase + HL_FLEX_GROW] = 0
    lf[lBase + HL_FLEX_SHRINK] = 0
    lu[lBase + HL_LAYOUT_FLAGS] = 0
    lu[lBase + HL_RESERVED] = 0

    const gBase = slot * SOA_GEO_STRIDE
    const gf = chunk.geoF32
    gf.fill(0, gBase, gBase + SOA_GEO_STRIDE)
    gf[gBase + HG_OPACITY] = 1
    gf[gBase + HG_SX] = 1
    gf[gBase + HG_SY] = 1

    const pBase = slot * SOA_PAINT_STRIDE
    chunk.paintU32.fill(0, pBase, pBase + SOA_PAINT_STRIDE)

    const handle = encodeSoAHandle(chunk.id, slot, gen)
    this.markDirty(handle, SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT | SOA_DIRTY_TOPOLOGY)
    return handle
  }

  freeNode(handle: number): boolean {
    const loc = this.resolveLive(handle)
    if (!loc) return false
    const { chunk, slot } = loc
    const tBase = slot * SOA_TOPO_STRIDE
    const parent = chunk.topo[tBase + TOPO_PARENT]
    if (parent !== NULL_HANDLE) this.removeChild(parent, handle)

    let child = chunk.topo[tBase + TOPO_FIRST_CHILD]
    while (child !== NULL_HANDLE) {
      const cLoc = this.resolveLive(child)
      if (!cLoc) break
      const cBase = cLoc.slot * SOA_TOPO_STRIDE
      const next = cLoc.chunk.topo[cBase + TOPO_NEXT_SIBLING]
      cLoc.chunk.topo[cBase + TOPO_PARENT] = NULL_HANDLE
      cLoc.chunk.topo[cBase + TOPO_PREV_SIBLING] = NULL_HANDLE
      cLoc.chunk.topo[cBase + TOPO_NEXT_SIBLING] = NULL_HANDLE
      child = next
    }

    const coldSlot = chunk.topo[tBase + TOPO_COLD_SLOT]
    if (coldSlot !== 0) this.releaseColdSlot(handle)

    const word = slot >>> 5
    const clearBit = ~(1 << (slot & 31))
    const bits = chunk.dirtyBits
    for (let ch = 0; ch < 4; ch++) {
      bits[ch * 8 + word] &= clearBit
    }
    chunk.topo.fill(0, tBase, tBase + SOA_TOPO_STRIDE)

    const next = chunk.generations[slot] + 1
    chunk.nextGen[slot] = next > 255 ? 1 : next
    chunk.generations[slot] = 0
    const wasFull = chunk.liveCount >= SOA_CHUNK_SIZE
    chunk.liveCount--
    this.liveNodes--
    chunk.freeSlots.push(slot)
    if (wasFull) this.nonFullChunks.push(chunk.id)
    return true
  }

  appendChild(parent: number, child: number): boolean {
    if (parent === child) return false
    const pLoc = this.resolveLive(parent)
    const cLoc = this.resolveLive(child)
    if (!pLoc || !cLoc) return false

    const cBase = cLoc.slot * SOA_TOPO_STRIDE
    const prevParent = cLoc.chunk.topo[cBase + TOPO_PARENT]
    if (prevParent !== NULL_HANDLE) this.removeChild(prevParent, child)

    const pBase = pLoc.slot * SOA_TOPO_STRIDE
    const last = pLoc.chunk.topo[pBase + TOPO_LAST_CHILD]
    cLoc.chunk.topo[cBase + TOPO_PARENT] = parent
    cLoc.chunk.topo[cBase + TOPO_PREV_SIBLING] = last
    cLoc.chunk.topo[cBase + TOPO_NEXT_SIBLING] = NULL_HANDLE

    if (last === NULL_HANDLE) {
      pLoc.chunk.topo[pBase + TOPO_FIRST_CHILD] = child
      pLoc.chunk.topo[pBase + TOPO_LAST_CHILD] = child
    } else {
      const lLoc = this.resolveLive(last)!
      lLoc.chunk.topo[lLoc.slot * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING] = child
      pLoc.chunk.topo[pBase + TOPO_LAST_CHILD] = child
    }
    this.markDirty(parent, SOA_DIRTY_LAYOUT | SOA_DIRTY_TOPOLOGY)
    return true
  }

  insertBefore(parent: number, child: number, before: number): boolean {
    if (before === NULL_HANDLE) return this.appendChild(parent, child)
    if (parent === child || child === before) return false
    const pLoc = this.resolveLive(parent)
    const cLoc = this.resolveLive(child)
    const bLoc = this.resolveLive(before)
    if (!pLoc || !cLoc || !bLoc) return false
    const bBase = bLoc.slot * SOA_TOPO_STRIDE
    if (bLoc.chunk.topo[bBase + TOPO_PARENT] !== parent) return false

    const cBase = cLoc.slot * SOA_TOPO_STRIDE
    const prevParent = cLoc.chunk.topo[cBase + TOPO_PARENT]
    if (prevParent !== NULL_HANDLE) this.removeChild(prevParent, child)

    const prevSib = bLoc.chunk.topo[bBase + TOPO_PREV_SIBLING]
    cLoc.chunk.topo[cBase + TOPO_PARENT] = parent
    cLoc.chunk.topo[cBase + TOPO_PREV_SIBLING] = prevSib
    cLoc.chunk.topo[cBase + TOPO_NEXT_SIBLING] = before
    bLoc.chunk.topo[bBase + TOPO_PREV_SIBLING] = child

    if (prevSib === NULL_HANDLE) {
      pLoc.chunk.topo[pLoc.slot * SOA_TOPO_STRIDE + TOPO_FIRST_CHILD] = child
    } else {
      const psLoc = this.resolveLive(prevSib)!
      psLoc.chunk.topo[psLoc.slot * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING] = child
    }
    this.markDirty(parent, SOA_DIRTY_LAYOUT | SOA_DIRTY_TOPOLOGY)
    return true
  }

  removeChild(parent: number, child: number): boolean {
    const pLoc = this.resolveLive(parent)
    const cLoc = this.resolveLive(child)
    if (!pLoc || !cLoc) return false
    const cBase = cLoc.slot * SOA_TOPO_STRIDE
    if (cLoc.chunk.topo[cBase + TOPO_PARENT] !== parent) return false

    const prev = cLoc.chunk.topo[cBase + TOPO_PREV_SIBLING]
    const next = cLoc.chunk.topo[cBase + TOPO_NEXT_SIBLING]
    const pBase = pLoc.slot * SOA_TOPO_STRIDE

    if (prev !== NULL_HANDLE) {
      const prevLoc = this.resolveLive(prev)!
      prevLoc.chunk.topo[prevLoc.slot * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING] = next
    } else {
      pLoc.chunk.topo[pBase + TOPO_FIRST_CHILD] = next
    }
    if (next !== NULL_HANDLE) {
      const nextLoc = this.resolveLive(next)!
      nextLoc.chunk.topo[nextLoc.slot * SOA_TOPO_STRIDE + TOPO_PREV_SIBLING] = prev
    } else {
      pLoc.chunk.topo[pBase + TOPO_LAST_CHILD] = prev
    }

    cLoc.chunk.topo[cBase + TOPO_PARENT] = NULL_HANDLE
    cLoc.chunk.topo[cBase + TOPO_PREV_SIBLING] = NULL_HANDLE
    cLoc.chunk.topo[cBase + TOPO_NEXT_SIBLING] = NULL_HANDLE
    this.markDirty(parent, SOA_DIRTY_LAYOUT | SOA_DIRTY_TOPOLOGY)
    return true
  }

  replaceChildren(parent: number, children: readonly number[]): void {
    const pLoc = this.resolveLive(parent)
    if (!pLoc) return
    const pBase = pLoc.slot * SOA_TOPO_STRIDE
    let cur = pLoc.chunk.topo[pBase + TOPO_FIRST_CHILD]
    let i = 0
    while (cur !== NULL_HANDLE && i < children.length && cur === children[i]) {
      const cLoc = this.resolveLive(cur)
      if (!cLoc) break
      cur = cLoc.chunk.topo[cLoc.slot * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING]
      i++
    }
    if (cur === NULL_HANDLE && i === children.length) return

    let old = pLoc.chunk.topo[pBase + TOPO_FIRST_CHILD]
    while (old !== NULL_HANDLE) {
      const oLoc = this.resolveLive(old)
      if (!oLoc) break
      const oBase = oLoc.slot * SOA_TOPO_STRIDE
      const next = oLoc.chunk.topo[oBase + TOPO_NEXT_SIBLING]
      oLoc.chunk.topo[oBase + TOPO_PARENT] = NULL_HANDLE
      oLoc.chunk.topo[oBase + TOPO_PREV_SIBLING] = NULL_HANDLE
      oLoc.chunk.topo[oBase + TOPO_NEXT_SIBLING] = NULL_HANDLE
      old = next
    }
    pLoc.chunk.topo[pBase + TOPO_FIRST_CHILD] = NULL_HANDLE
    pLoc.chunk.topo[pBase + TOPO_LAST_CHILD] = NULL_HANDLE

    for (let c = 0; c < children.length; c++) {
      const child = children[c]
      if (child !== NULL_HANDLE) this.appendChild(parent, child)
    }
  }

  childrenOf(parent: number): number[] {
    const out: number[] = []
    const pLoc = this.resolveLive(parent)
    if (!pLoc) return out
    let cur = pLoc.chunk.topo[pLoc.slot * SOA_TOPO_STRIDE + TOPO_FIRST_CHILD]
    while (cur !== NULL_HANDLE) {
      out.push(cur)
      const cLoc = this.resolveLive(cur)
      if (!cLoc) break
      cur = cLoc.chunk.topo[cLoc.slot * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING]
    }
    return out
  }

  parentOf(handle: number): number {
    const loc = this.resolveLive(handle)
    return loc ? loc.chunk.topo[loc.slot * SOA_TOPO_STRIDE + TOPO_PARENT] : NULL_HANDLE
  }

  kindOf(handle: number): HostKind | undefined {
    const loc = this.resolveLive(handle)
    return loc ? SOA_TO_HOST_KIND[loc.chunk.topo[loc.slot * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] & 0xff] : undefined
  }

  markDirty(handle: number, mask: number): void {
    const loc = this.resolveLive(handle)
    if (!loc || mask === 0) return
    const { chunk, slot } = loc
    const tBase = slot * SOA_TOPO_STRIDE
    chunk.topo[tBase + TOPO_DIRTY_MASK] |= mask

    const word = slot >>> 5
    const bit = 1 << (slot & 31)
    let propagate = 0
    if (mask & (SOA_DIRTY_LAYOUT | SOA_DIRTY_TEXT)) {
      chunk.dirtyBits[SOA_CHANNEL_LAYOUT * 8 + word] |= bit
      chunk.dirtyChannels |= 1 << SOA_CHANNEL_LAYOUT
      propagate |= SOA_DIRTY_SUBTREE_LAYOUT
    }
    if (mask & SOA_DIRTY_PAINT) {
      chunk.dirtyBits[SOA_CHANNEL_PAINT * 8 + word] |= bit
      chunk.dirtyChannels |= 1 << SOA_CHANNEL_PAINT
      propagate |= SOA_DIRTY_SUBTREE_PAINT
    }
    if (mask & SOA_DIRTY_TRANSFORM) {
      chunk.dirtyBits[SOA_CHANNEL_TRANSFORM * 8 + word] |= bit
      chunk.dirtyChannels |= 1 << SOA_CHANNEL_TRANSFORM
      propagate |= SOA_DIRTY_SUBTREE_TRANSFORM
    }
    if (mask & SOA_DIRTY_TOPOLOGY) {
      chunk.dirtyBits[SOA_CHANNEL_TOPOLOGY * 8 + word] |= bit
      chunk.dirtyChannels |= 1 << SOA_CHANNEL_TOPOLOGY
      propagate |= SOA_DIRTY_SUBTREE_TOPOLOGY
    }

    if (propagate === 0) return
    let anc = chunk.topo[tBase + TOPO_PARENT]
    while (anc !== NULL_HANDLE) {
      const aLoc = this.resolveLive(anc)
      if (!aLoc) break
      const aBase = aLoc.slot * SOA_TOPO_STRIDE
      const prev = aLoc.chunk.topo[aBase + TOPO_DIRTY_MASK]
      if ((prev & propagate) === propagate) break
      aLoc.chunk.topo[aBase + TOPO_DIRTY_MASK] = prev | propagate
      anc = aLoc.chunk.topo[aBase + TOPO_PARENT]
    }
  }

  forEachDirty(channel: 0 | 1 | 2 | 3, visit: (handle: number, chunk: SoAChunk, slot: number) => void): void {
    const chBit = 1 << channel
    const chOffset = channel * 8
    for (let c = 0; c < this.chunks.length; c++) {
      const chunk = this.chunks[c]
      if ((chunk.dirtyChannels & chBit) === 0) continue
      const bits = chunk.dirtyBits
      for (let w = 0; w < 8; w++) {
        let word = bits[chOffset + w]
        while (word !== 0) {
          const lsb = word & -word
          const bitIdx = 31 - Math.clz32(lsb)
          const slot = (w << 5) | bitIdx
          const gen = chunk.generations[slot]
          if (gen !== 0) visit(encodeSoAHandle(chunk.id, slot, gen), chunk, slot)
          word ^= lsb
        }
      }
    }
  }

  clearDirtyChannel(channel: 0 | 1 | 2 | 3): void {
    const chBit = 1 << channel
    const chOffset = channel * 8
    const maskToClear = channel === SOA_CHANNEL_LAYOUT
      ? (SOA_DIRTY_LAYOUT | SOA_DIRTY_TEXT | SOA_DIRTY_SUBTREE_LAYOUT)
      : channel === SOA_CHANNEL_PAINT
        ? (SOA_DIRTY_PAINT | SOA_DIRTY_SUBTREE_PAINT)
        : channel === SOA_CHANNEL_TRANSFORM
          ? (SOA_DIRTY_TRANSFORM | SOA_DIRTY_SUBTREE_TRANSFORM)
          : (SOA_DIRTY_TOPOLOGY | SOA_DIRTY_SUBTREE_TOPOLOGY)
    const inv = ~maskToClear
    for (let c = 0; c < this.chunks.length; c++) {
      const chunk = this.chunks[c]
      if ((chunk.dirtyChannels & chBit) !== 0) {
        chunk.dirtyBits.fill(0, chOffset, chOffset + 8)
        chunk.dirtyChannels &= ~chBit
      }
      const topo = chunk.topo
      for (let s = 0; s < chunk.bumpCursor; s++) {
        if (chunk.generations[s] !== 0) topo[s * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] &= inv
      }
    }
  }

  setHotLayoutF32(handle: number, field: number, value: number): boolean {
    const loc = this.resolveLive(handle)
    if (!loc) return false
    const idx = loc.slot * SOA_LAYOUT_STRIDE + field
    const f = loc.chunk.layoutF32
    const next = Math.fround(value)
    if (Object.is(f[idx], next)) return false
    f[idx] = next
    this.markDirty(handle, SOA_DIRTY_LAYOUT)
    return true
  }

  writePadding(handle: number, top: number, right: number, bottom: number, left: number): boolean {
    const loc = this.resolveLive(handle)
    if (!loc) return false
    const base = loc.slot * SOA_LAYOUT_STRIDE
    const f = loc.chunk.layoutF32
    const ft = Math.fround(top), fr = Math.fround(right), fb = Math.fround(bottom), fl = Math.fround(left)
    if (f[base + HL_PAD_TOP] === ft && f[base + HL_PAD_RIGHT] === fr &&
        f[base + HL_PAD_BOTTOM] === fb && f[base + HL_PAD_LEFT] === fl) return false
    f[base + HL_PAD_TOP] = ft
    f[base + HL_PAD_RIGHT] = fr
    f[base + HL_PAD_BOTTOM] = fb
    f[base + HL_PAD_LEFT] = fl
    this.markDirty(handle, SOA_DIRTY_LAYOUT)
    return true
  }

  writeGeometry(
    handle: number,
    x: number, y: number, w: number, h: number,
    measuredW: number, measuredH: number, contentW: number, contentH: number,
    naturalH: number, paintH: number,
  ): void {
    const loc = this.resolveLive(handle)
    if (!loc) return
    const base = loc.slot * SOA_GEO_STRIDE
    const g = loc.chunk.geoF32
    g[base + HG_BOUNDS_X] = x
    g[base + HG_BOUNDS_Y] = y
    g[base + HG_BOUNDS_W] = w
    g[base + HG_BOUNDS_H] = h
    g[base + HG_MEASURED_W] = measuredW
    g[base + HG_MEASURED_H] = measuredH
    g[base + HG_CONTENT_W] = contentW
    g[base + HG_CONTENT_H] = contentH
    g[base + HG_NATURAL_H] = naturalH
    g[base + HG_PAINT_H] = paintH
  }

  setHotPaintU32(handle: number, field: number, value: number, flagBit = 0): boolean {
    const loc = this.resolveLive(handle)
    if (!loc) return false
    const base = loc.slot * SOA_PAINT_STRIDE
    const u = loc.chunk.paintU32
    const uVal = value >>> 0
    const prevFlags = u[base + HP_PAINT_FLAGS]
    const nextFlags = (prevFlags | flagBit) >>> 0
    if (u[base + field] === uVal && prevFlags === nextFlags) return false
    u[base + field] = uVal
    u[base + HP_PAINT_FLAGS] = nextFlags
    this.markDirty(handle, SOA_DIRTY_PAINT)
    return true
  }

  setHotPaintF32(handle: number, field: number, value: number, flagBit = 0): boolean {
    const loc = this.resolveLive(handle)
    if (!loc) return false
    const base = loc.slot * SOA_PAINT_STRIDE
    const f = loc.chunk.paintF32
    const u = loc.chunk.paintU32
    const next = Math.fround(value)
    const prevFlags = u[base + HP_PAINT_FLAGS]
    const nextFlags = (prevFlags | flagBit) >>> 0
    if (Object.is(f[base + field], next) && prevFlags === nextFlags) return false
    f[base + field] = next
    u[base + HP_PAINT_FLAGS] = nextFlags
    this.markDirty(handle, SOA_DIRTY_PAINT)
    return true
  }

  clearHotPaintFlag(handle: number, flagMask: number): boolean {
    const loc = this.resolveLive(handle)
    if (!loc) return false
    const base = loc.slot * SOA_PAINT_STRIDE
    const u = loc.chunk.paintU32
    const prev = u[base + HP_PAINT_FLAGS]
    const next = (prev & ~flagMask) >>> 0
    if (prev === next) return false
    u[base + HP_PAINT_FLAGS] = next
    this.markDirty(handle, SOA_DIRTY_PAINT)
    return true
  }

  acquireColdSlot(handle: number): ColdSidecarEntry | undefined {
    const loc = this.resolveLive(handle)
    if (!loc) return undefined
    const tBase = loc.slot * SOA_TOPO_STRIDE
    let coldSlot = loc.chunk.topo[tBase + TOPO_COLD_SLOT]
    if (coldSlot !== 0) return this.coldPool[coldSlot]
    coldSlot = this.freeColdSlots.length > 0 ? this.freeColdSlots.pop()! : this.coldPool.length
    const entry = emptyColdEntry()
    this.coldPool[coldSlot] = entry
    this.coldLiveCount++
    loc.chunk.topo[tBase + TOPO_COLD_SLOT] = coldSlot
    loc.chunk.topo[tBase + TOPO_KIND_FLAGS] |= SOA_FLAG_HAS_COLD
    return entry
  }

  getCold(handle: number): ColdSidecarEntry | undefined {
    const loc = this.resolveLive(handle)
    if (!loc) return undefined
    const coldSlot = loc.chunk.topo[loc.slot * SOA_TOPO_STRIDE + TOPO_COLD_SLOT]
    return coldSlot !== 0 ? this.coldPool[coldSlot] : undefined
  }

  releaseColdSlot(handle: number): void {
    const loc = this.resolveLive(handle)
    if (!loc) return
    const tBase = loc.slot * SOA_TOPO_STRIDE
    const coldSlot = loc.chunk.topo[tBase + TOPO_COLD_SLOT]
    if (coldSlot === 0) return
    this.coldPool[coldSlot] = undefined
    this.freeColdSlots.push(coldSlot)
    this.coldLiveCount--
    loc.chunk.topo[tBase + TOPO_COLD_SLOT] = 0
    loc.chunk.topo[tBase + TOPO_KIND_FLAGS] &= ~SOA_FLAG_HAS_COLD
  }

  instantiateTemplate(template: CompiledSubtreeTemplate): Uint32Array {
    const n = template.nodeCount
    const handles = new Uint32Array(n)
    const { kinds, parentIndices, staticProps } = template
    for (let i = 0; i < n; i++) {
      const { chunk, slot } = this.allocChunkSlot()
      const gen = chunk.nextGen[slot]
      chunk.generations[slot] = gen
      chunk.liveCount++
      this.liveNodes++

      const code = kinds[i]
      const tBase = slot * SOA_TOPO_STRIDE
      const topo = chunk.topo
      topo[tBase + TOPO_PARENT] = NULL_HANDLE
      topo[tBase + TOPO_FIRST_CHILD] = NULL_HANDLE
      topo[tBase + TOPO_LAST_CHILD] = NULL_HANDLE
      topo[tBase + TOPO_PREV_SIBLING] = NULL_HANDLE
      topo[tBase + TOPO_NEXT_SIBLING] = NULL_HANDLE
      topo[tBase + TOPO_KIND_FLAGS] = (code | SOA_FLAG_IN_FLOW | (isContainerKindCode(code) ? SOA_FLAG_CONTAINER : 0)) >>> 0
      topo[tBase + TOPO_DIRTY_MASK] = 0
      topo[tBase + TOPO_COLD_SLOT] = 0

      const lBase = slot * SOA_LAYOUT_STRIDE
      const props = staticProps[i]
      chunk.layoutF32[lBase + HL_WIDTH] = numericDimension(props?.width)
      chunk.layoutF32[lBase + HL_HEIGHT] = numericDimension(props?.height)
      chunk.layoutF32[lBase + HL_MIN_W] = numericDimension(props?.minWidth)
      chunk.layoutF32[lBase + HL_MAX_W] = numericDimension(props?.maxWidth)
      chunk.layoutF32[lBase + HL_MIN_H] = numericDimension(props?.minHeight)
      chunk.layoutF32[lBase + HL_MAX_H] = numericDimension(props?.maxHeight)
      resolveStaticPadding(props, chunk.layoutF32, lBase)
      const gap = typeof props?.gap === "number" && Number.isFinite(props.gap) ? props.gap : 0
      chunk.layoutF32[lBase + HL_GAP_MAIN] = gap
      chunk.layoutF32[lBase + HL_GAP_CROSS] = typeof props?.rowGap === "number" ? props.rowGap : gap
      chunk.layoutF32[lBase + HL_FLEX_GROW] = typeof props?.flex === "number" ? props.flex : 0
      chunk.layoutF32[lBase + HL_FLEX_SHRINK] = typeof props?.shrink === "number" ? props.shrink : 0
      chunk.layoutU32[lBase + HL_LAYOUT_FLAGS] = 0
      chunk.layoutU32[lBase + HL_RESERVED] = 0

      const gBase = slot * SOA_GEO_STRIDE
      chunk.geoF32.fill(0, gBase, gBase + SOA_GEO_STRIDE)
      chunk.geoF32[gBase + HG_OPACITY] = 1
      chunk.geoF32[gBase + HG_SX] = 1
      chunk.geoF32[gBase + HG_SY] = 1

      const pBase = slot * SOA_PAINT_STRIDE
      chunk.paintU32.fill(0, pBase, pBase + SOA_PAINT_STRIDE)
      let pFlags = (code === SOA_KIND_TEXT || code === SOA_KIND_PARAGRAPH) ? SOA_PAINT_IS_TEXT : 0
      const style = props?.style as Record<string, unknown> | undefined
      const fill = tryPackLiteralColor(style?.fill)
      if (fill !== undefined) {
        chunk.paintU32[pBase + HP_FILL_COLOR] = fill
        pFlags |= SOA_PAINT_HAS_FILL
      }
      const border = style?.border as Record<string, unknown> | undefined
      if (border && typeof border.width === "number" && border.width > 0) {
        chunk.paintF32[pBase + HP_BORDER_WIDTH] = border.width
        const bColor = tryPackLiteralColor(border.color)
        if (bColor !== undefined) chunk.paintU32[pBase + HP_BORDER_COLOR] = bColor
        pFlags |= SOA_PAINT_HAS_BORDER
      }
      const radius = style?.radius
      if (typeof radius === "number" && Number.isFinite(radius)) {
        chunk.paintF32[pBase + HP_RADIUS] = radius
      }
      const textColor = tryPackLiteralColor(props?.color ?? style?.color)
      if (textColor !== undefined) {
        chunk.paintU32[pBase + HP_TEXT_COLOR] = textColor
        pFlags |= SOA_PAINT_HAS_TEXT_COLOR
      }
      chunk.paintU32[pBase + HP_PAINT_FLAGS] = pFlags

      const h = encodeSoAHandle(chunk.id, slot, gen)
      handles[i] = h
      if (code === SOA_KIND_TEXT || code === SOA_KIND_PARAGRAPH) {
        this.markDirty(h, SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT | SOA_DIRTY_TEXT)
      } else {
        this.markDirty(h, SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT)
      }
      const pIdx = parentIndices[i]
      if (pIdx >= 0) this.appendChild(handles[pIdx], h)
    }
    return handles
  }
}
