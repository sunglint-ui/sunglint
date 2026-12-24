import {
  colorChannels, resolveThemeColor,
  type CustomPassHandle, type CustomPassHost, type PaintColor, type Theme,
} from "@sunglint/ui"
import {
  packBandColumn, packFloat32Column, packRelativeX, prepareChartWindow, resolveReductionOptions, type ChartWindow,
  resolveYDomain, shouldReduceViewport,
  type ChartColumn, type ChartDomain, type ChartReductionMode, type ChartReductionOptions, type ChartSeries,
} from "./data"
import {
  CHART_FLAG_HAS_BASELINE, CHART_FLAG_IS_BAND, CHART_UNIFORM_BYTES,
  chartBandShader, chartLineShader, chartReduceComputeShader, chartReducedBandShader, chartReducedLineShader,
  writeChartUniforms,
} from "./shaders"

interface SeriesGpuSlot {
  readonly kind: "line" | "band"
  readonly hasFill: boolean
  yBuf: number
  yCapacityBytes: number
  yRevision: number
  lastY?: ChartColumn
  lastYMin?: ChartColumn
  lastYMax?: ChartColumn
  lastLength: number
  readonly uniformBuf: number
  readonly fillUniformBuf: number
  bucketBuf: number
  bucketCapacityBins: number
  activeReduced: boolean
  lastReduceKey?: string
  reducePass?: CustomPassHandle
  readonly directFillPass?: CustomPassHandle
  reducedFillPass?: CustomPassHandle
  readonly directLinePass?: CustomPassHandle
  reducedLinePass?: CustomPassHandle
}

export interface ChartSyncInput {
  readonly x: ChartColumn
  readonly series: readonly ChartSeries[]
  readonly xDomain?: ChartDomain
  readonly yDomain?: ChartDomain
  readonly reduction?: ChartReductionMode | ChartReductionOptions
  readonly theme: Theme
}

export interface ChartSyncResult {
  readonly handles: readonly CustomPassHandle[]
  readonly handlesChanged: boolean
}

function resolveColorRgba(theme: Theme, color: PaintColor, opacity = 1): readonly [number, number, number, number] {
  const [r, g, b, a] = colorChannels(resolveThemeColor(theme, color))
  const alpha = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1
  return [r, g, b, a * alpha]
}

function asUint8(view: ArrayBufferView): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
}

function alignBufferBytes(bytes: number): number {
  return Math.max(16, (bytes + 15) & ~15)
}

/**
 * Manages shared-X and per-series columnar GPU storage buffers and custom pass handles for a `<Chart>`.
 * Pan/zoom updates only write 64-byte uniform blocks and `updateCustomPass` configs — zero X/Y data re-uploads
 * and zero `<CanvasLayer>` redraws.
 */
export class ChartGpuEngine {
  private xBuf = 0
  private xCapacityBytes = 0
  private lastX?: ChartColumn
  private window?: ChartWindow
  private originX = 0
  private xLength = 0
  private readonly slots: SeriesGpuSlot[] = []
  private handles: CustomPassHandle[] = []
  private readonly uniformScratch = new ArrayBuffer(CHART_UNIFORM_BYTES)
  private readonly uniformF32 = new Float32Array(this.uniformScratch)
  private readonly uniformU32 = new Uint32Array(this.uniformScratch)
  private readonly uniformBytes = new Uint8Array(this.uniformScratch)
  private disposed = false

  /** Diagnostic counters for verifying zero-upload pan/zoom behavior. */
  xUploads = 0
  yUploads = 0
  uniformUploads = 0

  constructor(private readonly host: CustomPassHost) {}

  private ensureBuffer(currentId: number, currentCapacity: number, neededBytes: number): { id: number; capacity: number } {
    const required = alignBufferBytes(neededBytes)
    if (currentId !== 0 && currentCapacity >= required) {
      return { id: currentId, capacity: currentCapacity }
    }
    if (currentId !== 0) this.host.releaseStorageBuffer(currentId)
    const capacity = Math.max(required, currentCapacity > 0 ? currentCapacity * 2 : required)
    const id = this.host.createStorageBuffer(capacity)
    return { id, capacity }
  }

  private createSlot(kind: "line" | "band", hasFill: boolean): SeriesGpuSlot {
    const uniformBuf = this.host.createStorageBuffer(CHART_UNIFORM_BYTES)
    const fillUniformBuf = hasFill ? this.host.createStorageBuffer(CHART_UNIFORM_BYTES) : 0
    const directFillPass = (kind === "band" || hasFill)
      ? this.host.createCustomPass(chartBandShader, {
        vertexCount: 0,
        instanceCount: 0,
        uniformBuffer: kind === "band" ? uniformBuf : fillUniformBuf,
      })
      : undefined
    const directLinePass = kind === "line"
      ? this.host.createCustomPass(chartLineShader, {
        vertexCount: 0,
        instanceCount: 0,
        uniformBuffer: uniformBuf,
      })
      : undefined
    return {
      kind,
      hasFill,
      yBuf: 0,
      yCapacityBytes: 0,
      yRevision: 0,
      lastLength: 0,
      uniformBuf,
      fillUniformBuf,
      bucketBuf: 0,
      bucketCapacityBins: 0,
      activeReduced: false,
      directFillPass,
      directLinePass,
    }
  }

  private ensureReducedPasses(slot: SeriesGpuSlot): void {
    if (!slot.reducePass) {
      slot.reducePass = this.host.createCustomPass(chartReduceComputeShader, {
        vertexCount: 0,
        instanceCount: 0,
        uniformBuffer: slot.uniformBuf,
        workgroups: [0, 0, 0],
        computeOnUpdate: true,
      })
      slot.lastReduceKey = undefined
    }
    if ((slot.kind === "band" || slot.hasFill) && !slot.reducedFillPass) {
      slot.reducedFillPass = this.host.createCustomPass(chartReducedBandShader, {
        vertexCount: 0,
        instanceCount: 0,
        uniformBuffer: slot.kind === "band" ? slot.uniformBuf : slot.fillUniformBuf,
      })
    }
    if (slot.kind === "line" && !slot.reducedLinePass) {
      slot.reducedLinePass = this.host.createCustomPass(chartReducedLineShader, {
        vertexCount: 0,
        instanceCount: 0,
        uniformBuffer: slot.uniformBuf,
      })
    }
  }

  private releaseSlot(slot: SeriesGpuSlot): void {
    if (slot.reducePass) this.host.releaseCustomPass(slot.reducePass)
    if (slot.directFillPass) this.host.releaseCustomPass(slot.directFillPass)
    if (slot.reducedFillPass) this.host.releaseCustomPass(slot.reducedFillPass)
    if (slot.directLinePass) this.host.releaseCustomPass(slot.directLinePass)
    if (slot.reducedLinePass) this.host.releaseCustomPass(slot.reducedLinePass)
    if (slot.yBuf) this.host.releaseStorageBuffer(slot.yBuf)
    if (slot.bucketBuf) this.host.releaseStorageBuffer(slot.bucketBuf)
    this.host.releaseStorageBuffer(slot.uniformBuf)
    if (slot.fillUniformBuf) this.host.releaseStorageBuffer(slot.fillUniformBuf)
  }

  private rebuildHandleList(): CustomPassHandle[] {
    const next: CustomPassHandle[] = []
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!
      if (slot.activeReduced) {
        if (slot.reducePass) next.push(slot.reducePass)
        if (slot.reducedFillPass) next.push(slot.reducedFillPass)
        if (slot.reducedLinePass) next.push(slot.reducedLinePass)
      } else {
        if (slot.directFillPass) next.push(slot.directFillPass)
        if (slot.directLinePass) next.push(slot.directLinePass)
      }
    }
    this.handles = next
    return next
  }

  sync(input: ChartSyncInput): ChartSyncResult {
    if (this.disposed) return { handles: [], handlesChanged: false }
    const { x, series, theme } = input
    const count = x.length

    // 1. Upload shared X column only when its reference or length changes.
    if (this.lastX !== x || this.xLength !== count) {
      this.lastX = x
      this.xLength = count
      this.window = undefined
      if (count > 0) {
        const packed = packRelativeX(x)
        this.originX = packed.originX
        const ensured = this.ensureBuffer(this.xBuf, this.xCapacityBytes, packed.data.byteLength)
        this.xBuf = ensured.id
        this.xCapacityBytes = ensured.capacity
        this.host.writeStorageBuffer(this.xBuf, 0, asUint8(packed.data))
        this.xUploads++
      } else {
        this.originX = 0
      }
    }

    // 2. Reconcile per-series slots only when count, kind, or area-fill presence changes.
    let handlesChanged = false
    while (this.slots.length > series.length) {
      this.releaseSlot(this.slots.pop()!)
      handlesChanged = true
    }
    for (let i = 0; i < series.length; i++) {
      const item = series[i]!
      const hasFill = item.kind === "line" && item.fill !== undefined
      const existing = this.slots[i]
      if (!existing) {
        this.slots.push(this.createSlot(item.kind, hasFill))
        handlesChanged = true
      } else if (existing.kind !== item.kind || existing.hasFill !== hasFill) {
        this.releaseSlot(existing)
        this.slots[i] = this.createSlot(item.kind, hasFill)
        handlesChanged = true
      }
    }

    // 3. Resolve viewport domain and visible index slice (O(log N) binary search).
    this.window = prepareChartWindow(x, input.xDomain, this.window)
    const { domain: [xMin, xMax], slice } = this.window
    const [yMin, yMax] = resolveYDomain(series, slice, input.yDomain)
    const { mode, maxBins } = resolveReductionOptions(input.reduction)
    const reduce = shouldReduceViewport(slice.count, mode, maxBins)
    const xMinRel = xMin - this.originX
    const xMaxRel = xMax - this.originX

    // 4. Sync each series column (cached) and update its 64-byte uniform + pass config.
    for (let i = 0; i < series.length; i++) {
      const item = series[i]!
      const slot = this.slots[i]!
      const isBand = item.kind === "band"

      if (count > 0) {
        if (isBand) {
          if (slot.lastYMin !== item.yMin || slot.lastYMax !== item.yMax || slot.lastLength !== count) {
            slot.lastYMin = item.yMin
            slot.lastYMax = item.yMax
            slot.lastY = undefined
            slot.lastLength = count
            const packed = packBandColumn(item.yMin, item.yMax, count)
            const ensured = this.ensureBuffer(slot.yBuf, slot.yCapacityBytes, packed.byteLength)
            slot.yBuf = ensured.id
            slot.yCapacityBytes = ensured.capacity
            this.host.writeStorageBuffer(slot.yBuf, 0, asUint8(packed))
            slot.yRevision++
            this.yUploads++
          }
        } else {
          if (slot.lastY !== item.y || slot.lastLength !== count) {
            slot.lastY = item.y
            slot.lastYMin = undefined
            slot.lastYMax = undefined
            slot.lastLength = count
            const packed = packFloat32Column(item.y, count)
            const ensured = this.ensureBuffer(slot.yBuf, slot.yCapacityBytes, packed.byteLength)
            slot.yBuf = ensured.id
            slot.yCapacityBytes = ensured.capacity
            this.host.writeStorageBuffer(slot.yBuf, 0, asUint8(packed))
            slot.yRevision++
            this.yUploads++
          }
        }
      }

      const seriesLen = isBand
        ? Math.min(count, item.yMin.length, item.yMax.length)
        : Math.min(count, item.y.length)
      const sliceStart = Math.min(slice.start, seriesLen)
      const sliceEnd = Math.min(slice.end, seriesLen)
      const visibleCount = Math.max(0, sliceEnd - sliceStart)
      const canDraw = visibleCount >= 2 && this.xBuf !== 0 && slot.yBuf !== 0
      const useReduced = canDraw && reduce
      const binCount = useReduced ? maxBins : 0

      if (useReduced) {
        this.ensureReducedPasses(slot)
        if (slot.bucketBuf === 0 || slot.bucketCapacityBins < binCount) {
          const ensured = this.ensureBuffer(slot.bucketBuf, slot.bucketCapacityBins * 16, binCount * 16)
          slot.bucketBuf = ensured.id
          slot.bucketCapacityBins = Math.floor(ensured.capacity / 16)
        }
      }
      if (slot.activeReduced !== useReduced) {
        slot.activeReduced = useReduced
        handlesChanged = true
      }

      const flags = isBand ? CHART_FLAG_IS_BAND : (slot.hasFill ? CHART_FLAG_HAS_BASELINE : 0)
      const baseline = !isBand && item.baseline !== undefined && Number.isFinite(item.baseline) ? item.baseline : yMin
      const primaryColor = resolveColorRgba(theme, item.color, item.opacity ?? 1)
      const lineWidth = !isBand && item.width !== undefined && Number.isFinite(item.width) ? Math.max(0.25, item.width) : 1.5

      writeChartUniforms(this.uniformF32, this.uniformU32, {
        xMin: xMinRel,
        xMax: xMaxRel,
        yMin,
        yMax,
        color: primaryColor,
        startIdx: sliceStart,
        endIdx: sliceEnd,
        binCount,
        flags,
        lineWidth,
        baseline,
      })
      this.host.writeStorageBuffer(slot.uniformBuf, 0, this.uniformBytes)
      this.uniformUploads++

      if (!isBand && slot.hasFill && item.fill !== undefined) {
        const fillColor = resolveColorRgba(theme, item.fill, item.fillOpacity ?? 0.22)
        writeChartUniforms(this.uniformF32, this.uniformU32, {
          xMin: xMinRel,
          xMax: xMaxRel,
          yMin,
          yMax,
          color: fillColor,
          startIdx: sliceStart,
          endIdx: sliceEnd,
          binCount,
          flags: CHART_FLAG_HAS_BASELINE,
          lineWidth,
          baseline,
        })
        this.host.writeStorageBuffer(slot.fillUniformBuf, 0, this.uniformBytes)
        this.uniformUploads++
      }

      if (slot.reducePass) {
        const reduceKey = useReduced
          ? `${this.xUploads}:${slot.yRevision}:${sliceStart}:${sliceEnd}:${xMinRel}:${xMaxRel}:${binCount}:${isBand ? 1 : 0}:${slot.bucketBuf}`
          : "off"
        if (slot.lastReduceKey !== reduceKey) {
          slot.lastReduceKey = reduceKey
          this.host.updateCustomPass(slot.reducePass, {
            vertexCount: 0,
            instanceCount: 0,
            uniformBuffer: slot.uniformBuf,
            data0: this.xBuf,
            data1: slot.yBuf,
            rwData: slot.bucketBuf,
            workgroups: useReduced ? [Math.ceil(binCount / 64), 1, 1] : [0, 0, 0],
            computeOnUpdate: true,
          })
        }
      }

      if (slot.directFillPass) {
        const fillUniform = isBand ? slot.uniformBuf : slot.fillUniformBuf
        this.host.updateCustomPass(slot.directFillPass, {
          vertexCount: canDraw && !useReduced ? 6 : 0,
          instanceCount: canDraw && !useReduced ? visibleCount - 1 : 0,
          uniformBuffer: fillUniform,
          data0: this.xBuf,
          data1: slot.yBuf,
        })
      }
      if (slot.reducedFillPass) {
        const fillUniform = isBand ? slot.uniformBuf : slot.fillUniformBuf
        this.host.updateCustomPass(slot.reducedFillPass, {
          vertexCount: useReduced ? 6 : 0,
          instanceCount: useReduced ? binCount : 0,
          uniformBuffer: fillUniform,
          data0: slot.bucketBuf,
        })
      }

      if (slot.directLinePass) {
        this.host.updateCustomPass(slot.directLinePass, {
          vertexCount: canDraw && !useReduced ? 6 : 0,
          instanceCount: canDraw && !useReduced ? visibleCount - 1 : 0,
          uniformBuffer: slot.uniformBuf,
          data0: this.xBuf,
          data1: slot.yBuf,
        })
      }
      if (slot.reducedLinePass) {
        this.host.updateCustomPass(slot.reducedLinePass, {
          vertexCount: useReduced ? 6 : 0,
          instanceCount: useReduced ? Math.max(1, binCount * 2 - 1) : 0,
          uniformBuffer: slot.uniformBuf,
          data0: slot.bucketBuf,
        })
      }
    }

    if (handlesChanged) this.rebuildHandleList()
    this.host.requestPresent()
    return { handles: this.handles, handlesChanged }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (let i = 0; i < this.slots.length; i++) this.releaseSlot(this.slots[i]!)
    this.slots.length = 0
    this.handles = []
    if (this.xBuf) {
      this.host.releaseStorageBuffer(this.xBuf)
      this.xBuf = 0
      this.xCapacityBytes = 0
    }
    this.lastX = undefined
    this.xLength = 0
    this.window = undefined
  }
}
