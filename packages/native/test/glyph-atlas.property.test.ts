import { expect, test } from "bun:test"
import { DecimalRuns, PackedGlyphBuffer, TextRunCache, WordRuns, type FragmentPaint, type ParagraphLine } from "@sunglint/ui/host"
import { random } from "../../ui/test/harness"
import type { NativeGlyphAddon, NativeTextFont } from "../src/gpu/addon"
import { GlyphAtlas, type GlyphSample } from "../src/gpu/glyph-atlas"
import { createNativeAtlas } from "../src/gpu/texture-atlas"

test("run eviction agrees with a recency list through hits, weight overflow, pruning and clears", () => {
  const pick = random(72)
  const cache = new TextRunCache<number>(8, 28, weight => weight)
  let ordered: { key: string; weight: number }[] = []
  for (let step = 0; step < 8_000; step++) {
    if (step % 503 === 0) {
      cache.clear()
      ordered = []
    } else if (step % 43 === 0) {
      const residue = step % 3
      cache.deleteIf(weight => weight % 3 === residue)
      ordered = ordered.filter(run => run.weight % 3 !== residue)
    }
    const key = pick() < 0.05 ? "oversized key" : String(Math.floor(pick() * 18))
    const at = ordered.findIndex(run => run.key === key)
    expect(cache.get(key)).toBe(ordered[at]?.weight)
    if (at >= 0) {
      ordered.push(ordered.splice(at, 1)[0])
    } else {
      const weight = Math.floor(pick() * 10)
      cache.add(key, weight)
      if (weight > 7 || key.length > 7) continue
      ordered.push({ key, weight })
      while (ordered.length > 8 || ordered.reduce((sum, run) => sum + run.weight, 0) > 28) ordered.shift()
    }
  }
})

const bitmap = { pixels: new Uint8Array(4), width: 1, height: 1, left: 0, top: 0, colored: false }
const metrics = { width: 1, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 1, actualBoundingBoxAscent: 1, actualBoundingBoxDescent: 0 }

function atlasFor(source: NativeGlyphAddon, pageSize = 64, allowDecimals = false) {
  const fonts = new Map<string, NativeTextFont>()
  const released: number[] = []
  let next = 0
  const textures = createNativeAtlas({
    maxTextureDimension2D: pageSize,
    textureRegions: { createTexture: () => ++next, writeTexture() {} },
    releaseTexture: id => released.push(id),
  })!
  const fontFor = (name: string) => {
    let font = fonts.get(name)
    if (!font) fonts.set(name, font = {} as NativeTextFont)
    return font
  }
  const decimals = allowDecimals ? new DecimalRuns({
    fontFor, measure: () => metrics, advance: (_, value) => value.length,
    shape: (font, value) => source.shapeTextGlyphs(font, value, false),
  }) : undefined
  const atlas = new GlyphAtlas(source, fontFor, textures, pageSize - 2, () => metrics, decimals)
  return { atlas, released }
}

function release(samples: readonly GlyphSample[]): void {
  for (const sample of samples) sample.texture.references--
}

test("raster identity follows the font, face, glyph, scale, phase and revision across placement and page eviction", () => {
  let rasters = 0
  const { atlas, released } = atlasFor({
    shapeTextGlyphs: (_font, text) => [{
      face: text === "B" ? 1 : 0, glyphs: Float64Array.of(text === "C" ? 8 : 7, 0, 0, 0),
    }],
    rasterizeGlyph() { rasters++; return bitmap },
  }, 3) // One padded bitmap per page, so the texture ID identifies the raster.
  const pages = new Set<number>()
  for (const revision of [0, 1]) for (const font of ["regular", "bold"]) for (const char of ["A", "B", "C"]) {
    for (const scale of [1, 1.5, 2]) for (const phase of [0, 0.25, 0.5, 0.75]) {
      const a = atlas.acquireText(char, font, "#112233", 0, 12, scale, revision, (-3 + phase) / scale)!
      const b = atlas.acquireText(char, font, "#445566", 10, 12, scale, revision, (5 + phase) / scale)!
      expect(b[0].texture).toBe(a[0].texture)
      expect(a[0].texture.references).toBe(2)
      expect(a[0].box.x).toBe(-3 / scale)
      expect(b[0].box.x).toBe(5 / scale)
      expect(pages.has(a[0].texture.id)).toBe(false)
      pages.add(a[0].texture.id)
      release(a)
      release(b)
    }
  }
  expect(rasters).toBe(pages.size)
  const first = () => atlas.acquireText("A", "regular", "#112233", 0, 12, 1, 0, -3)!
  const old = first()
  release(old)
  atlas.prune()
  expect(released).toContain(old[0].texture.id)
  const fresh = first()
  expect(fresh[0].texture.id).not.toBe(old[0].texture.id)
  expect(rasters).toBe(pages.size + 1)
  release(fresh)
  atlas.dispose()
})

test("glyph placement uses the published line baseline for plain and rich rows at every scale", () => {
  const { atlas } = atlasFor({
    shapeTextGlyphs: () => [{ face: 0, glyphs: Float64Array.of(42, 0, 0, 0) }],
    rasterizeGlyph: () => bitmap,
  })
  const fragment = { x: 0, text: "X", color: "#112233" as const, font: "font", direction: "ltr" as const, underline: 0 }
  try {
    for (const scale of [1, 1.5, 2]) for (const y of [0, 19.25]) for (const baseline of [7, 13.5, 23.25, 7]) {
      const line = { y, baseline, height: 28, width: 12, direction: "ltr" as const, left: 0, right: 12, fragments: [] }
      const a = atlas.acquireText("X", "font", fragment.color, y, line.height, scale, 0, 0, baseline)!
      const b = atlas.acquire(line, [fragment], 0, scale, 0)!
      expect(a[0].box.y).toBe(Math.round((y + baseline) * scale) / scale)
      expect(a[0].box).toEqual(b[0].box)
      expect(a[0].texture).toBe(b[0].texture)
      release(a)
      release(b)
    }
  } finally { atlas.dispose() }
})

test("atlas refusal ends the line exactly once and never poisons the next transaction", () => {
  const font = {} as NativeTextFont
  const fontFor = () => font
  const shape = (_: NativeTextFont, s: string) => [{
    face: 0, glyphs: Float64Array.from([...s].flatMap((ch, i) => [ch.charCodeAt(0), i, 0, i])),
  }]
  const source = { fontFor, shape, measure: () => metrics, advance: (_: NativeTextFont, s: string) => s.length }
  for (const text of ["123", "one two"]) for (const packed of [false, true]) {
    const unique = new Set("X" + text).size
    for (let k = 1; k <= unique; k++) {
      let attempts = 0, writes = 0
      const textures = createNativeAtlas({
        maxTextureDimension2D: 64, releaseTexture() {},
        textureRegions: { createTexture: () => 1, writeTexture() { writes++ } },
      })!
      const words = new WordRuns({
        fontFor, prepare: (_, inputs) => inputs.map(word => ({
          spaceFace: 0, spaceId: 32, afterSpace: 1, advance: word.length, deltaR: 0,
          glyphs: Float64Array.from([...word].flatMap((ch, i) => [0, ch.charCodeAt(0), i, 0])),
        })),
      })
      words.resolve("font", "two one", 0)
      const atlas = new GlyphAtlas({ shapeTextGlyphs: shape, rasterizeGlyph: () => bitmap }, fontFor, {
        insert: (data, w, h) => ++attempts === k ? undefined : textures.insert(data, w, h),
      }, 32, () => metrics, new DecimalRuns(source), words)
      const target = new PackedGlyphBuffer()
      const line = { y: 0, baseline: 8, width: 20, height: 12, direction: "ltr" as const, left: 0, right: 20, fragments: [] }
      const style = { color: "#112233" as const, font: "font", direction: "ltr" as const, underline: 0 }
      const fragments = [{ ...style, text: "X", x: 0 }, { ...style, text, x: 5 }]
      try {
        if (packed) expect(atlas.emitGlyphs(target, line, fragments, 0, 1, 0)).toBe(false)
        else expect(atlas.acquire(line, fragments, 0, 1, 0)).toBeUndefined()
        textures.flush()
        expect([attempts, writes, target.count, target.runCount]).toEqual([k, 0, 0, 0])
        expect(atlas.emitGlyphs(target, line, fragments, 0, 1, 0)).toBe(true)
        textures.flush()
        expect([attempts, writes, target.count]).toEqual([k + unique, unique, 1 + text.length])
      } finally { target.releaseAll(); atlas.dispose() }
    }
  }
})

test("a failed digit raster publishes only the full shaper's result and preserves preceding fragments", () => {
  const attempts: number[] = []
  const { atlas } = atlasFor({
    shapeTextGlyphs: (_font, text) => [{
      face: 0, glyphs: text === "123" ? Float64Array.of(77, 0, 0, 0) :
        Float64Array.from([...text].flatMap((char, i) => [char.charCodeAt(0), i, 0, i])),
    }],
    rasterizeGlyph(_font, _face, id) {
      attempts.push(id)
      return id === 50 ? undefined : bitmap
    },
  }, 64, true)
  const plain = atlas.acquireText("123", "font", "#112233", 0, 12, 1, 0)!
  expect(attempts).toEqual([49, 50, 77])
  expect(plain).toHaveLength(1)
  expect(plain[0].texture.references).toBe(1)
  const line = { y: 0, baseline: 8, width: 20, height: 12, direction: "ltr" as const, left: 0, right: 20, fragments: [] }
  const fragment = { x: 0, color: "#112233" as const, font: "font", direction: "ltr" as const, underline: 0 }
  const rich = atlas.acquire(line, [{ ...fragment, text: "X" }, { ...fragment, text: "123", x: 5 }], 0, 1, 0)!
  expect(rich.map(sample => sample.box.x)).toEqual([0, 5])
  expect(rich[1].uv).toEqual(plain[0].uv)
  expect(plain[0].texture.references).toBe(3)
  release(plain)
  release(rich)
  expect(plain[0].texture.references).toBe(0)
  atlas.dispose()
})

test("a known oversized key rejects the whole suffix before any other allocation", () => {
  const calls: number[] = []
  const { atlas } = atlasFor({
    shapeTextGlyphs: (_, text) => [{
      face: 0, glyphs: Float64Array.from([...text].flatMap((ch, i) => [ch.charCodeAt(0), i, 0, i])),
    }],
    rasterizeGlyph(_, __, id) { calls.push(id); return id === 33 ? undefined : bitmap },
  })
  try {
    for (let k = 0; k <= 8; k++) {
      expect(atlas.acquireText("abcdefgh".slice(0, k) + "!", "font", "#112233", 0, 12, 1, 0)).toBeUndefined()
    }
    expect(calls).toEqual([33])
  } finally { atlas.dispose() }
})

test("an empty glyph and an unavailable raster keep distinct, bounded results", () => {
  let calls = 0
  const { atlas } = atlasFor({
    shapeTextGlyphs: (_font, text) => [{ face: 0, glyphs: Float64Array.of(text.charCodeAt(0), 0, 0, 0) }],
    rasterizeGlyph(_font, _face, id) {
      calls++
      return id % 2 === 0 ? null : undefined
    },
  })
  function check(id: number, y: number) {
    const result = atlas.acquireText(String.fromCharCode(id), "font", "#000000", y, 12, 1, 0)
    if (id % 2 === 0) expect(result).toEqual([])
    else expect(result).toBeUndefined()
  }
  for (let id = 0x400; id < 0x900; id++) check(id, 0)
  const initial = calls
  // Changing the baseline bypasses the line cache while keeping the raster key.
  check(0x8fe, 10)
  check(0x8ff, 10)
  expect(calls).toBe(initial)
  check(0x400, 10)
  check(0x401, 10)
  expect(calls).toBe(initial + 2)
  atlas.dispose()
})

test("TextRunCache keeps exact weight and lastKey invariants across overwrites and zero-capacity bounds", () => {
  const cache = new TextRunCache<number>(3, 12, weight => weight)
  cache.add("a", 3)
  cache.add("a", 2)
  cache.add("b", 3)
  cache.add("c", 3)
  // Overwriting "a" must not leak the previous weight (total is 2+3+3=8 <= 12).
  expect(cache.get("a")).toBe(2)
  expect(cache.get("b")).toBe(3)
  expect(cache.get("c")).toBe(3)

  // Overwriting with an oversized entry removes the stale entry cleanly.
  cache.add("c", 9)
  expect(cache.get("c")).toBeUndefined()
  expect(cache.get("a")).toBe(2)

  // Deleting and reinserting after eviction never loses track of the oldest entry.
  cache.add("d", 3)
  cache.add("e", 3)
  cache.deleteIf(w => w === 3)
  cache.add("f", 2)
  cache.add("g", 2)
  cache.add("h", 2)
  cache.add("i", 2)
  expect(cache.get("a")).toBeUndefined()
  expect(cache.get("f")).toBeUndefined()
  expect(cache.get("g")).toBe(2)
  expect(cache.get("h")).toBe(2)
  expect(cache.get("i")).toBe(2)
})

test("transient atlas capacity failure does not permanently poison a glyph as oversize", () => {
  let full = true
  let rasters = 0
  const textures = createNativeAtlas({
    maxTextureDimension2D: 64,
    textureRegions: { createTexture: () => 1, writeTexture() {} },
    releaseTexture() {},
  })!
  const wrappedAtlas = {
    insert(pixels: Uint8Array, width: number, height: number) {
      if (full) return undefined
      return textures.insert(pixels, width, height)
    },
  }
  const font = {} as NativeTextFont
  const atlas = new GlyphAtlas(
    {
      shapeTextGlyphs: () => [{ face: 0, glyphs: Float64Array.of(65, 0, 0, 0) }],
      rasterizeGlyph: () => { rasters++; return bitmap },
    },
    () => font,
    wrappedAtlas,
    62,
    () => metrics,
  )
  try {
    expect(atlas.acquireText("A", "regular", "#112233", 0, 12, 1, 0)).toBeUndefined()
    expect(rasters).toBe(1)

    // Once atlas capacity becomes available, the same glyph must enter the atlas without poisoning.
    full = false
    const samples = atlas.acquireText("A", "regular", "#112233", 0, 12, 1, 0)
    expect(samples).toBeDefined()
    expect(samples).toHaveLength(1)
    expect(rasters).toBe(2)
    release(samples!)
  } finally {
    atlas.dispose()
  }
})

test("TextRunCache 2-hit probationary admission resists reflow scans and shrinks cleanly", () => {
  const cache = new TextRunCache<number>(4, 40, weight => weight, true)
  // First sighting of hot keys enters Probation only (not Main).
  expect(cache.add("hot-1", 5)).toBe(false)
  expect(cache.add("hot-2", 5)).toBe(false)
  expect(cache.size).toBe(0)
  expect(cache.probationSize).toBe(2)

  // Second sighting promotes hot keys into Main LRU.
  expect(cache.add("hot-1", 5)).toBe(true)
  expect(cache.add("hot-2", 5)).toBe(true)
  expect(cache.size).toBe(2)
  expect(cache.get("hot-1")).toBe(5)
  expect(cache.get("hot-2")).toBe(5)

  // A 200-key one-shot reflow sweep must NOT evict hot-1 or hot-2 from Main.
  for (let i = 0; i < 200; i++) {
    expect(cache.add(`transient-width-${i}`, 5)).toBe(false)
  }
  expect(cache.size).toBe(2)
  expect(cache.get("hot-1")).toBe(5)
  expect(cache.get("hot-2")).toBe(5)
  expect(cache.probationSize).toBeLessThanOrEqual(16)

  // Shrinking to 25% retains at most 1 entry (newest hot key) and trims probation.
  const evicted = cache.shrinkTo(0.25)
  expect(evicted).toBe(1)
  expect(cache.size).toBe(1)
  expect(cache.get("hot-2")).toBe(5)
  expect(cache.get("hot-1")).toBeUndefined()
  expect(cache.probationSize).toBeLessThanOrEqual(4)
})

test("GlyphAtlas.shrink respects soft vs aggressive spare-page retention and never releases live pages", () => {
  let rasters = 0
  const { atlas, released } = atlasFor({
    shapeTextGlyphs: (_font, text) => [{
      face: 0, glyphs: Float64Array.of(text.charCodeAt(0), 0, 0, 0),
    }],
    rasterizeGlyph() { rasters++; return bitmap },
  }, 3) // 1 glyph per page so each glyph gets its own page ID.
  try {
    const live = atlas.acquireText("A", "regular", "#112233", 0, 12, 1, 0)!
    const idle1 = atlas.acquireText("B", "regular", "#112233", 0, 12, 1, 0)!
    const idle2 = atlas.acquireText("C", "regular", "#112233", 0, 12, 1, 0)!
    const liveId = live[0].texture.id
    const idle1Id = idle1[0].texture.id
    const idle2Id = idle2[0].texture.id
    release(idle1)
    release(idle2)

    // Soft shrink (level 1): frees idle1, keeps 1 spare unreferenced page (idle2), never frees live.
    atlas.shrink(1)
    expect(released).toContain(idle1Id)
    expect(released).not.toContain(idle2Id)
    expect(released).not.toContain(liveId)
    expect(live[0].texture.references).toBe(1)

    // Aggressive shrink (level 2): frees even the spare unreferenced page (idle2), still never frees live.
    atlas.shrink(2)
    expect(released).toContain(idle2Id)
    expect(released).not.toContain(liveId)
    expect(live[0].texture.references).toBe(1)

    // Recovery after shrink rebuilds identical glyph placement.
    const rebuilt = atlas.acquireText("C", "regular", "#112233", 0, 12, 1, 0)!
    expect(rebuilt).toHaveLength(1)
    expect(rebuilt[0].box).toEqual(idle2[0].box)
    expect(rasters).toBe(4)

    release(live)
    release(rebuilt)
  } finally {
    atlas.dispose()
  }
})

test("packed keys follow mutable fragment scratch, placement and font revision across cache hits", () => {
  const source: NativeGlyphAddon = {
    shapeTextGlyphs: (_, text, rtl) => [{
      face: rtl ? 1 : 0, glyphs: Float64Array.of(text.charCodeAt(0), rtl ? 1 : 0, 0, 0),
    }],
    rasterizeGlyph: () => bitmap,
  }
  const warm = atlasFor(source, 64).atlas
  const reference = atlasFor(source, 64).atlas
  const buffer = new PackedGlyphBuffer()
  const line: ParagraphLine = { y: 0, baseline: 9, height: 12, fragments: [], width: 20, direction: "ltr", left: 0, right: 20 }
  const f: FragmentPaint = { text: "a", font: "regular", color: "#ff0000", x: 0, direction: "ltr", underline: 0 }
  const fragments = [f]
  let scale = 1, revision = 0, x = 0
  function emit(atlas: GlyphAtlas, paragraph: boolean) {
    const ok = paragraph ? atlas.emitGlyphs(buffer, line, fragments, x, scale, revision) :
      atlas.emitTextGlyphs(buffer, f.text, f.font, f.color, line.y, 12, scale, revision, x, line.baseline)
    expect(ok).toBe(true)
    const result = [Array.from(buffer.words.slice(0, 12 * buffer.count)), buffer.runTextures.slice(0, buffer.runCount).map(t => t?.id)]
    buffer.releaseAll()
    return result
  }
  const mutations = [
    () => { f.color = "#00ff00" }, () => { f.x++ }, () => { f.direction = "rtl" },
    () => { f.font = "bold" }, () => { f.text = "b" }, () => { line.y++ },
    () => { x += 2 }, () => { scale = 2 }, () => { revision++ },
    () => { fragments.push({ ...f, x: 11 }) }, () => { fragments.pop() },
    () => { warm.shrink(1); reference.shrink(1) }, () => { warm.clearCache() },
  ]
  for (const mutate of mutations) {
    for (let i = 0; i < 5; i++) {
      if (i === 4) mutate()
      for (const paragraph of [true, false]) {
        reference.clearCache()
        expect(emit(warm, paragraph)).toEqual(emit(reference, paragraph))
      }
    }
  }
})

test("failed line transactions discard only their own cells, even on a shared live page", () => {
  const font = {} as NativeTextFont
  for (const fault of ["throw", "oversize", "full"]) for (const packed of [false, true]) {
    for (let k = 1; k <= 5; k++) {
      const uploaded: number[] = []
      const textures = createNativeAtlas({
        maxTextureDimension2D: 64, releaseTexture() {},
        textureRegions: {
          createTexture: () => 1,
          writeTexture(_id, _x, _y, _w, _h, pixels) { uploaded.push(pixels[0]) },
        },
      })!
      let fail = true
      const atlas = new GlyphAtlas({
        shapeTextGlyphs: (_, text) => [{
          face: 0, glyphs: Float64Array.from([...text].flatMap((ch, i) => [ch.charCodeAt(0), i, 0, i])),
        }],
        rasterizeGlyph(_, __, id) {
          if (fail && id === 33) {
            if (fault === "throw") throw new Error("plan failed")
            if (fault === "oversize") return
          }
          return { ...bitmap, pixels: new Uint8Array(4).fill(id) }
        },
      }, () => font, {
        insert: (source, w, h) => fail && fault === "full" && source instanceof Uint8Array && source[0] === 33
          ? undefined : textures.insert(source, w, h),
      }, 32, () => metrics)
      const buffer = new PackedGlyphBuffer()
      const emit = (text: string) => atlas.emitTextGlyphs(buffer, text, "font", "#000000", 0, 12, 1, 0)
      const prefix = "ABCDE".slice(0, k)
      const attempt = () => packed ? emit(prefix + "!") : !!atlas.acquireText(prefix + "!", "font", "#000000", 0, 12, 1, 0)
      try {
        expect(emit("ZZ")).toBe(true)
        const page = buffer.runTextures[0]!
        if (fault === "throw") expect(attempt).toThrow("plan failed")
        else expect(attempt()).toBe(false)
        expect([buffer.count, buffer.runCount, buffer.runCounts[0], page.references]).toEqual([2, 1, 2, 2])
        textures.flush()
        expect(uploaded).toEqual([90])
        fail = false
        expect(emit(prefix)).toBe(true)
        textures.flush()
        expect(uploaded).toEqual([90, ...Array.from(prefix, c => c.charCodeAt(0))])
        buffer.releaseAll()
        expect(page.references).toBe(0)
      } finally { buffer.releaseAll(); atlas.dispose() }
    }
  }
})

test("a prepared batch requests the whole missing set once and cannot overwrite a committed prefix", () => {
  const font = {} as NativeTextFont
  const n = 4097 // Larger than the former 16 retries of 256 slots each.
  let registered = 0, attempts = 0, writes = 0, page = 0
  const invalidated: number[] = []
  const textures = createNativeAtlas({
    maxTextureDimension2D: 512, releaseTexture() {},
    textureRegions: { createTexture: () => 1, writeTexture() { writes++ } },
  })!
  const atlas = new GlyphAtlas({
    shapeTextGlyphs: () => [{ face: 0, glyphs: Float64Array.of(9, 0, 0, 0) }],
    rasterizeGlyph: () => bitmap,
    registerAtlasGlyphs(_, __, ___, ints, _floats, count) {
      expect(count).toBe(n)
      expect(ints[7 * (n - 1) + 1]).toBe(n)
      page = ints[4]
      registered++
    },
    unregisterAtlasPage(id) { invalidated.push(id); return n },
    emitPreparedTextLines(_, __, ___, words, _meta, _pages, missing, status) {
      attempts++
      if (registered) return 3 // Producer rejects the complete batch on retry.
      words[0] = 12345
      status[1] = n
      for (let i = 0; i < Math.min(n, missing.length / 3); i++) missing[3 * i + 1] = i + 1
      return 1
    },
  }, () => font, textures, 32, () => metrics)
  const target = new PackedGlyphBuffer()
  const draw = () => atlas.emitPreparedTextLines(target, {}, new Int32Array(), "font", "#000000", 0, 1, 12, 10, 1, 0, new Float64Array(6))
  try {
    expect(draw()).toBe(false)
    textures.flush()
    expect([attempts, registered, invalidated, writes, target.count]).toEqual([3, 1, [page], 0, 0])
    expect(atlas.emitTextGlyphs(target, "Z", "font", "#000000", 0, 12, 1, 0)).toBe(true)
    const first = target.words.slice(0, 12)
    expect(draw()).toBe(false)
    expect(target.words.slice(0, 12)).toEqual(first)
    expect([attempts, target.count, target.runTextures[0]!.references]).toEqual([3, 1, 1])
    textures.flush()
    expect(writes).toBe(1)
  } finally { target.releaseAll(); atlas.dispose() }
})

test("cold suffix batches preserve scalar allocation order, phases, fallback faces and repeated no-ink keys", () => {
  const pick = random(3901)
  const groups: number[][] = []
  const scalar: number[][] = []
  const shape: NativeGlyphAddon["shapeTextGlyphs"] = (_, text) => text.split("|").map((part, i) => ({
    face: i % 2,
    glyphs: Float64Array.from([...part].flatMap((ch, j) => [ch.charCodeAt(0), j * 1.25, j % 3 - 1, j])),
  }))
  const a = atlasFor({
    shapeTextGlyphs: shape,
    rasterizeGlyph(_, face, id, _scale, phase) {
      scalar.push([face, id * 4 + phase * 4])
      return id === 32 ? null : bitmap
    },
  }).atlas
  const b = atlasFor({
    shapeTextGlyphs: shape,
    rasterizeGlyph() { throw new Error("unexpected scalar lookup") },
    prepareGlyphs(_, face, keys) {
      expect(new Set(keys).size).toBe(keys.length)
      for (const key of keys) groups.push([face, key])
      return Array.from(keys, k => (k >> 2) === 32 ? null : bitmap)
    },
    rasterizeGlyphBatch() { throw new Error("the mock supplies pixels") },
  }).atlas
  try {
    for (let i = 0; i < 250; i++) {
      const text = Array.from({ length: 20 }, () => "A BAA中|Q"[Math.floor(pick() * 8)]).join("")
      const x = Math.round(pick() * 16) / 4 - 2
      const draw = (atlas: GlyphAtlas) => {
        const samples = atlas.acquireText(text, "f", "#123456", 1, 14, [1, 1.25, 2][i % 3], i >> 6, x)!
        const result = samples.map(s => [s.texture.id, s.uv, s.box])
        release(samples)
        if (!(i % 31)) atlas.prune(true)
        return result
      }
      expect(draw(b)).toEqual(draw(a))
      expect(groups).toEqual(scalar)
      scalar.length = groups.length = 0
    }
  } finally { a.dispose(); b.dispose() }
})

test("replaying mixed tints only changes committed visible ordinals and rejects invalid paint atomically", () => {
  let shapes = 0
  const { atlas } = atlasFor({
    shapeTextGlyphs(_, text) {
      shapes++
      return [{ face: 0, glyphs: Float64Array.from([...text].flatMap((ch, i) => [ch.charCodeAt(0), i, 0, i])) }]
    },
    rasterizeGlyph: (_, __, id) => id === 32 ? null : bitmap,
  })
  const target = new PackedGlyphBuffer()
  const line: ParagraphLine = { y: 0, baseline: 9, height: 12, fragments: [], width: 20, direction: "ltr", left: 0, right: 20 }
  const fragments: FragmentPaint[] = ["a a", " ", "b"].map((text, i) =>
    ({ text, x: i * 5, color: "#ff0000", font: "f", direction: "ltr", underline: 0 }))
  const emit = () => atlas.emitGlyphs(target, line, fragments, 0, 1, 0)
  const set = (i: number, color: FragmentPaint["color"]) => { fragments[i] = { ...fragments[i], color } }
  try {
    for (let i = 0; i < 2; i++) { expect(emit()).toBe(true); target.releaseAll() }
    expect(emit()).toBe(true)
    const page = target.runTextures[0]!
    const original = target.words.slice(0, 36)
    set(0, "#00ff00")
    set(1, "#123456")
    set(2, "#bad-color")
    for (let i = 0; i < 2; i++) {
      expect(emit).toThrow("Invalid hex color")
      expect([target.count, page.references]).toEqual([3, 3])
    }
    set(2, "#0000ff")
    expect(emit()).toBe(true)
    const copy = original.slice()
    copy[9] = copy[21] = 0xff00ff00
    copy[33] = 0xffff0000
    expect(target.words.slice(36, 72)).toEqual(copy)
    for (let i = 0; i < 3; i++) set(i, "#ff0000")
    expect(emit()).toBe(true)
    expect(target.words.slice(72, 108)).toEqual(original)
    expect(target.words.slice(0, 36)).toEqual(original)
    expect([shapes, page.references]).toEqual([3, 9])
  } finally { target.releaseAll(); atlas.dispose() }
})
