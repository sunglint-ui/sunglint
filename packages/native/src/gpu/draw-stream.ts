import {
  batchPublication, batchScissor, Compositor, publishedBatchClips,
  type Batch, type Clip, type CompositeFrame, type CompositeSegment, type CompositeViewport,
} from "@sunglint/ui/host"

const batchWords = 8

export interface NativeDrawPacket {
  readonly draws: Uint32Array
  readonly drawCalls: number
  readonly compositionRenders: number
  readonly compositionTextureBytes: number
  readonly samplesBackdrop: boolean
  readonly allowsPartialRedraw: boolean
  readonly hasBackdrop: boolean
  commit(): void
}

interface PackedSpan {
  readonly at: number
  readonly length: number
  readonly scissor: Clip["bounds"]
}

interface CachedPacket {
  readonly publication: object
  readonly spans?: Map<readonly Batch[], PackedSpan>
  readonly clips?: readonly Clip[]
  readonly viewport: CompositeViewport
  readonly packet: NativeDrawPacket
}

function sameViewport(a: CompositeViewport, b: CompositeViewport): boolean {
  return a.width === b.width && a.height === b.height && a.pixelWidth === b.pixelWidth &&
    a.pixelHeight === b.pixelHeight && a.originX === b.originX && a.originY === b.originY
}

/** One target owns its packet storage. Only a successful submission commits its contents. */
export class NativeDrawStream {
  private readonly compositor = new Compositor()
  private readonly opacityScratch = new Float32Array(1)
  private readonly opacityBits = new Uint32Array(this.opacityScratch.buffer)
  private drawsScratch = new Uint32Array(64)
  private spare?: Uint32Array<ArrayBuffer>
  private clipBounds = new Float64Array(0)
  private cached?: CachedPacket
  private pending?: NativeDrawPacket
  /** CPU work in the last prepare, excluding the backend submission. */
  encodedWords = 0
  copiedWords = 0

  invalidate(): void {
    this.cached = undefined
    this.invalidateCaptures()
  }

  /** New source pixels require recapture but do not change how the commands are packed. */
  invalidateCaptures(): void {
    this.pending = undefined
    this.compositor.invalidate()
  }

  prepare(batches: readonly Batch[], viewport: CompositeViewport, blendBackdropContent = false): NativeDrawPacket {
    const cached = this.cached
    // Both the words and clip coordinates below share writable storage with the last packet.
    this.pending = this.cached = undefined
    this.encodedWords = this.copiedWords = 0
    const clips = publishedBatchClips(batches)
    if (clips && cached?.clips === clips && sameViewport(cached.viewport, viewport) && this.clipsMatch(clips)) {
      return this.pending = cached.packet
    }

    const plan = this.compositor.beginFrame(batches, viewport)
    const publication = batchPublication(batches)
    const spans = publication && !clips ? new Map<readonly Batch[], PackedSpan>() : undefined
    const packet: NativeDrawPacket = {
      ...this.encode(plan, viewport, blendBackdropContent, spans, cached?.publication === publication ? cached : undefined),
      compositionTextureBytes: plan.textureBytes,
      allowsPartialRedraw: plan.allowsPartialRedraw,
      hasBackdrop: plan.backdropSize !== undefined,
      commit: () => {
        if (this.pending !== packet) return
        this.pending = undefined
        plan.commit()
        this.cached = entry
      },
    }
    if (clips) {
      const words = clips.length * 4
      if (words > this.clipBounds.length) this.clipBounds = new Float64Array(Math.max(words, this.clipBounds.length * 2))
      for (let i = 0; i < clips.length; i++) {
        const b = clips[i].bounds
        const at = i * 4
        this.clipBounds[at] = b.x
        this.clipBounds[at + 1] = b.y
        this.clipBounds[at + 2] = b.width
        this.clipBounds[at + 3] = b.height
      }
    }
    const entry = publication && { publication, clips, spans, viewport: { ...viewport }, packet }
    return this.pending = packet
  }

  private clipsMatch(clips: readonly Clip[]): boolean {
    for (let i = 0; i < clips.length; i++) {
      const b = clips[i].bounds
      const at = i * 4
      if (this.clipBounds[at] !== b.x || this.clipBounds[at + 1] !== b.y ||
          this.clipBounds[at + 2] !== b.width || this.clipBounds[at + 3] !== b.height) return false
    }
    return true
  }

  private encode(
    plan: CompositeFrame, viewport: CompositeViewport, blendBackdropContent: boolean,
    spans: CachedPacket["spans"], cached?: CachedPacket,
  ) {
    const { pixelWidth: width, pixelHeight: height, originX = 0, originY = 0 } = viewport
    const sx = width / viewport.width
    const sy = height / viewport.height
    let dst = this.drawsScratch
    let packedLen = 0
    let drawCalls = 0
    let compositionRenders = 0
    let samplesBackdrop = false
    const opacity = this.opacityScratch
    const opacityBits = this.opacityBits
    // Spans are disjoint and inserted in packet order. Until we consume the next
    // span, its first word bounds the prefix that can safely be overwritten.
    const source = cached?.packet.draws
    const remaining = cached?.spans?.values()
    let protectedSpan = remaining?.next().value
    let committed = source?.length ?? 0
    const reserve = (next: number) => {
      if (next <= dst.length && (!protectedSpan || next <= protectedSpan.at)) return
      const size = next <= dst.length ? dst.length : Math.max(next, dst.length * 2)
      const target = this.spare && this.spare.length >= size ? this.spare : new Uint32Array(size)
      if (packedLen) target.set(dst.subarray(0, packedLen))
      this.copiedWords += packedLen
      this.spare = dst
      dst = this.drawsScratch = target
      protectedSpan = undefined
      committed = 0
    }
    const pushDraw = (w0: number, w1: number, w2: number, w3: number, w4: number, w5: number, w6: number, w7: number) => {
      const start = packedLen
      this.encodedWords += batchWords
      dst[start] = w0; dst[start + 1] = w1; dst[start + 2] = w2; dst[start + 3] = w3
      dst[start + 4] = w4; dst[start + 5] = w5; dst[start + 6] = w6; dst[start + 7] = w7
      packedLen += batchWords
    }
    // A live pass must still be sampled. Its projected record is the complete
    // dependency key, including absolute composition jumps and packed float bits.
    const emit = (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => {
      const at = packedLen
      if (at < committed && dst[at] === a && dst[at + 1] === b && dst[at + 2] === c && dst[at + 3] === d &&
          dst[at + 4] === e && dst[at + 5] === f && dst[at + 6] === g && dst[at + 7] === h) {
        packedLen += batchWords
        return
      }
      reserve(at + batchWords)
      pushDraw(a, b, c, d, e, f, g, h)
    }
    const pack = (list: readonly CompositeSegment[], sampleContent: boolean): void => {
      for (const command of list) {
        if (command.kind === "draws") {
          const { batches } = command
          const at = packedLen
          const box = batchScissor(command.clip, width, height, sx, sy, originX, originY)
          const previous = cached?.spans?.get(batches)
          if (previous && previous === protectedSpan) protectedSpan = remaining!.next().value
          if (!box) continue
          if (previous && previous.scissor.x === box.x && previous.scissor.y === box.y &&
              previous.scissor.width === box.width && previous.scissor.height === box.height) {
            const { length } = previous
            if (previous.at !== at || !committed) {
              reserve(at + length)
              dst.set(source!.subarray(previous.at, previous.at + length), at)
              this.copiedWords += length
            }
            packedLen += length
            drawCalls += length / batchWords
            spans?.set(batches, previous.at === at ? previous : { at, length, scissor: box })
            continue
          }
          reserve(at + batchWords * batches.length)
          for (const { start, count, texture, shader } of batches) {
            if (count === 0) continue
            pushDraw(start, count, texture ?? 0, shader ?? 0, box.x, box.y, box.width, box.height)
            drawCalls++
          }
          spans?.set(batches, { at, length: packedLen - at, scissor: box })
        } else if (command.kind === "composite") {
          const scope = command.scope
          opacity[0] = scope.opacity
          const alphaBits = opacityBits[0]
          opacity[0] = scope.rotateX
          const rxBits = opacityBits[0]
          opacity[0] = scope.rotateY
          const ryBits = opacityBits[0]
          const begin = packedLen
          reserve(begin + batchWords)
          packedLen += batchWords
          const { x, y, width, height } = command.bounds
          opacity[0] = scope.perspective * Math.min(sx, sy)
          const perspBits = opacityBits[0]
          const hasCustom3d = scope.has3d || scope.backfaceHidden || scope.pivotX !== 0.5 || scope.pivotY !== 0.5
          const px = Math.round(Math.max(0, Math.min(1, scope.pivotX)) * 32767)
          const py = Math.round(Math.max(0, Math.min(1, scope.pivotY)) * 32767)
          const flags = hasCustom3d
            ? ((0x80000000 | (scope.backfaceHidden ? 0x40000000 : 0) | (py << 15) | px) >>> 0)
            : 0
          emit(3, 0, x, y, width, height, perspBits, flags)
          if (command.capture) { compositionRenders++; pack(command.segments, false) }
          const end = packedLen
          packedLen = begin
          emit(1, 0, scope.id, Number(command.capture), alphaBits, end / batchWords, rxBits, ryBits)
          packedLen = end
          emit(2, 0, scope.id, 0, 0, 0, 0, 0)
          drawCalls++
        } else if (command.kind === "custom") {
          const { scissor, bounds, pass } = command
          emit(5, 0, pass.passKind, pass.resourceId, scissor.x, scissor.y, scissor.width, scissor.height)
          emit(6, 0, bounds.x, bounds.y, bounds.width, bounds.height, pass.hasCompute ? 1 : 0, 0)
          drawCalls++
        } else {
          const { start, count, shader } = command.batch
          if (count === 0) continue
          const { bounds, scissor } = command
          opacity[0] = command.opacity
          const strength = opacityBits[0]
          opacity[0] = command.sigma
          const flags = (Math.ceil(command.maxDisplacement) << 1) | Number(command.needsBlur)
          emit(4, 0, bounds.x, bounds.y, bounds.width, bounds.height, strength, opacityBits[0])
          emit(start, count, flags, shader ?? 0, scissor.x, scissor.y, scissor.width, scissor.height)
          drawCalls += (command.needsBlur ? 2 : 1) + (sampleContent ? 2 : 0)
          if (sampleContent) samplesBackdrop = true
        }
      }
    }
    if (plan.plain) {
      reserve(plan.plain.length * batchWords)
      const write = committed ? emit : pushDraw
      let last: Clip | undefined | null = null
      let box: Clip["bounds"] | undefined
      for (const batch of plan.plain) {
        if (batch.clip !== last) {
          last = batch.clip
          box = batchScissor(last, width, height, sx, sy, originX, originY)
        }
        if (!box || !batch.count) continue
        write(batch.start, batch.count, batch.texture ?? 0, batch.shader ?? 0, box.x, box.y, box.width, box.height)
        drawCalls++
      }
    } else pack(plan.segments, blendBackdropContent)
    return { draws: dst.subarray(0, packedLen), drawCalls, compositionRenders, samplesBackdrop }
  }
}
