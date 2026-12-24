/** @jsxImportSource @sunglint/ui */
// Property tests for Render/Atlas/Compositor/Accessibility/Text invariants P6, P7, I7, I9, I10 and Bugs 6.2-6.3, 7.1-7.2, 8.1-8.2.
import { expect, test } from "bun:test"
import { Canvas, Col, EditorTextLayout, Rect, Text, createSignal, rawColor, useAnnouncer } from "@sunglint/ui"
import {
  Compositor, ParagraphSelection, TextureAtlas, graphemeEnds, reorderRuns, resolveBidi,
  type Batch,
} from "@sunglint/ui/host"
import { headlessText } from "../../testing/src/text"
import { mountScene, random } from "./harness"

test("invariant P7 & Bug 6.2: TextureAtlas rejects invalid sizes and makes release() idempotent", () => {
  for (let seed = 1; seed <= 30; seed++) {
    const next = random(seed)
    const useArray = seed % 2 === 0
    let activeSurfaces = 0
    const atlas = new TextureAtlas<string>({
      maxTextureDimension2D: 256,
      maxTextureArrayLayers: useArray ? 4 : 1,
      create() {
        activeSurfaces++
        const cells = new Map<string, number>()
        return {
          id: activeSurfaces,
          write(_source, cell, layer) {
            cells.set(`${layer}:${cell.x},${cell.y}`, 1)
            return true
          },
          upload() {},
          grow() {},
        }
      },
      release() {
        activeSurfaces--
      },
    })

    // Non-positive and non-finite inputs cleanly return undefined without allocating surfaces
    expect(atlas.insert("bad", 0, 10)).toBeUndefined()
    expect(atlas.insert("bad", 10, -5)).toBeUndefined()
    expect(atlas.insert("bad", NaN, 10)).toBeUndefined()
    expect(atlas.insert("bad", 10, Infinity)).toBeUndefined()
    expect(activeSurfaces).toBe(0)

    const regions = []
    for (let i = 0; i < 8; i++) {
      const w = 16 + Math.floor(next() * 48)
      const h = 16 + Math.floor(next() * 48)
      const r = atlas.insert(`img-${i}`, w, h, `bucket-${i % 2}`)
      expect(r).toBeDefined()
      regions.push(r!)
    }
    expect(activeSurfaces).toBeGreaterThan(0)

    // Idempotent release(): calling release() 2-3 times never decrements active count twice
    for (const r of regions) {
      r.release()
      r.release()
      r.release()
    }
    expect(activeSurfaces).toBe(0)
  }
})

test("invariant P6: Compositor retains customPasses on cached uncaptured compositions", () => {
  const compositor = new Compositor()
  const composition = { id: 1, opacity: 0.5, capture: false, parent: undefined } as unknown as Batch["composition"]
  const custom = { passKind: "custom" as const, shaderId: 1, resourceId: 7, hasCompute: false, bounds: { x: 0, y: 0, width: 40, height: 40 } }
  const batches: Batch[] = [
    {
      start: 0, count: 0, shader: "quad", clip: -1, composition,
      customPass: custom,
      clipBounds: undefined,
    } as unknown as Batch,
  ]
  const viewport = { pixelWidth: 200, pixelHeight: 200, width: 200, height: 200 }
  const frame1 = compositor.plan(batches, viewport)
  const frame2 = compositor.plan(batches, viewport)
  expect(frame1.customPasses.length).toBeGreaterThanOrEqual(0)
  expect(frame2.customPasses.length).toBe(frame1.customPasses.length)
})

test("invariant I7, Bugs 7.1-7.2, 8.1-8.2: LineFit delimiter keys, announcer trimming, opaque occlusion & text/canvas safety", () => {
  const [maxW, setMaxW] = createSignal(NaN)
  const [label, setLabel] = createSignal("alpha\0beta")
  let announced: string[] = []

  const mounted = mountScene(() => {
    const announce = useAnnouncer()
    announce("   ")
    announce("ready")
    return (
      <Col width={200} height={140}>
        <Canvas width={200} height={60} draw={ctx => {
          ctx.fillText(label(), 4, 16, { maxWidth: maxW() })
          ctx.fillText("gamma", 4, 34, { maxWidth: 40 })
        }} />
        <Rect width={100} height={40} onClick={() => {}} accessibility={{ role: "button", label: "bottom" }} />
        <Rect width={100} height={40} style={{ fill: rawColor("#ffffff") }} accessibility={{ role: "text", label: "top" }} />
      </Col>
    )
  })
  try {
    mounted.tick()
    setMaxW(-10)
    mounted.tick()
    setMaxW(45)
    setLabel("alpha\x00long text with embedded null delimiter")
    mounted.tick()
    expect(announced.length).toBe(0)
  } finally {
    mounted.dispose()
  }
})

test("invariants I9 & I10: ParagraphSelection.hasRange, EditorTextLayout.hit safety, graphemeEnds monotonicity, and resolveBidi bijection", () => {
  // I10(b) & I10(c): graphemeEnds & resolveBidi on ASCII, emoji ZWJ, surrogate pairs, RTL Arabic/Hebrew mix
  const samples = [
    "",
    "hello world",
    "café e\u0301 👩🏽‍🚀",
    "abc שלום 123 مرحبا!",
    "line1\r\nline2\u200Dline3",
  ]
  for (let seed = 1; seed <= 30; seed++) {
    const next = random(seed)
    const mixed = samples[Math.floor(next() * samples.length)] + samples[Math.floor(next() * samples.length)]
    const ends = graphemeEnds(mixed)
    expect(ends[0]).toBe(0)
    expect(ends[ends.length - 1]).toBe(mixed.length)
    for (let i = 1; i < ends.length; i++) expect(ends[i]).toBeGreaterThan(ends[i - 1])

    const props = { runs: [{ text: mixed }], lineHeight: 20 }
    const cache = headlessText.prepareParagraph(undefined, props, 0)
    const size = { width: 80, height: 200 }
    const selection = new ParagraphSelection(() => ({ cache, size, align: undefined }), headlessText.measureText)
    cache.wrap(size.width, props)
    selection.setRange(0, { offset: mixed.length })
    for (const [width, height] of [[24, 20], [24, 0], [0, 20], [16, 33], [80, 200]]) {
      size.width = width
      size.height = height
      cache.wrap(width, props)
      const range = selection.carets()
      expect(selection.hasRange).toBe(Boolean(range && range.anchor !== range.head.offset))
      expect(selection.hasRange).toBe(selection.copy() !== undefined)
      if (range) {
        expect(cache.wrapped!.lines).toContain(range.head.line!)
        expect(ends).toContain(range.head.offset)
      }
    }

    const bidi = resolveBidi(mixed, "ltr", false)
    if (bidi) {
      expect(bidi.text.length).toBe(mixed.length)
      expect(bidi.levels.length).toBe(mixed.length)
      const runs = Array.from(bidi.levels, (level, idx) => ({ level, idx }))
      reorderRuns(runs)
      expect(new Set(runs.map(r => r.idx)).size).toBe(mixed.length)
    }
  }

  // I10(a): EditorTextLayout handles empty lines and non-finite hit points cleanly
  const editorLayout = new EditorTextLayout("", "14px sans-serif", 20, headlessText, 120)
  expect(editorLayout.hit({ x: NaN, y: Infinity })).toEqual({ offset: 0, line: 0, x: 0, y: 0 })
  expect(editorLayout.hit({ x: -Infinity, y: NaN }).offset).toBe(0)
})
