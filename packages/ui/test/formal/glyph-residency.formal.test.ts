import { expect, test } from "bun:test"
import { PackedGlyphBuffer } from "../../src/render/resources"
import type { NativeGlyphPlan, NativeTextFont } from "../../../native/src/gpu/addon"
import { GlyphAtlas } from "../../../native/src/gpu/glyph-atlas"
import { createNativeAtlas } from "../../../native/src/gpu/texture-atlas"
import { modelCheck } from "./model-checker"

type State = { phase: "absent" | "pending" | "resident"; held: boolean }
type Event = "samples" | "packed" | "release" | "flush" | "fail" | "evict"
type Result = { state: State; prepared: number; batches: number; uploaded: number; references: number; retried: number; freed: number }
const empty: State = { phase: "absent", held: false }
const font = {} as NativeTextFont

// The oracle has two distinct cells and four placements on one page. Reconstruct
// each starting state, execute the production edge and probe the remaining work.
function step(from: State, event: Event): Result {
  let prepared = 0, batches = 0, uploaded = 0, freed = 0, fail = false
  const plans = new Map<NativeGlyphPlan, number>()
  const textures = createNativeAtlas({
    maxTextureDimension2D: 64, releaseTexture() { freed++ },
    textureRegions: {
      createTexture: () => 1,
      writeTexture() { throw new Error("expected batch") },
      writeTextureRegions(_, layer, rects, bytes) {
        expect(layer).toBe(0)
        expect([...rects]).toEqual([0, 0, 6, 3])
        expect(bytes.length).toBe(72)
        if (fail) throw new Error("transient upload failure")
        uploaded++
      },
    },
  })!
  const atlas = new GlyphAtlas({
    shapeTextGlyphs: () => [{ face: 0, glyphs: Float64Array.from([1, 2, 2, 1].flatMap((id, i) => [id, i, 0, i])) }],
    rasterizeGlyph() { throw new Error("expected deferred glyphs") },
    prepareGlyphs(_, __, keys) {
      batches++
      expect([...keys]).toEqual([4, 8])
      prepared += keys.length
      return Array.from(keys, key => {
        const plan = { left: 0, top: 0, width: 1, height: 1, colored: false }
        plans.set(plan, key / 4)
        return plan
      })
    },
    rasterizeGlyphBatch(pending) {
      expect(pending.map(item => plans.get(item))).toEqual([1, 2])
      return new Uint8Array(72)
    },
  }, () => font, textures, 32)
  const buffer = new PackedGlyphBuffer()
  const pack = () => atlas.emitTextGlyphs(buffer, "abba", "font", "#112233", 0, 16, 1, 0, 0, 12)
  try {
    if (from.phase !== "absent") {
      expect(pack()).toBe(true)
      if (from.phase === "resident") textures.flush()
      if (!from.held) buffer.releaseAll()
    }
    prepared = batches = uploaded = freed = 0
    const page = buffer.runTextures[0]
    if (event === "packed") expect(pack()).toBe(true)
    if (event === "samples") {
      const samples = atlas.acquireText("abba", "font", "#ff0000", 3, 16, 1, 0, 1, 12)!
      expect(samples).toHaveLength(4)
      for (const sample of samples) sample.texture.references--
    }
    if (event === "release") buffer.releaseAll()
    if (event === "evict") atlas.prune(true)
    if (event === "flush") textures.flush()
    if (event === "fail") {
      fail = true
      if (from.phase === "pending") expect(() => textures.flush()).toThrow("transient upload")
      else textures.flush()
      fail = false
    }
    const references = (page ?? buffer.runTextures[0])?.references ?? 0
    const before = uploaded
    textures.flush()
    const retried = uploaded - before
    textures.flush()
    expect(uploaded).toBe(before + retried)
    const absent = freed || (from.phase === "absent" && prepared === 0)
    const phase = absent ? "absent" : retried ? "pending" : "resident"
    return { state: { phase, held: references > 0 }, prepared, batches, uploaded: before, references, retried, freed }
  } finally {
    buffer.releaseAll()
    atlas.dispose()
  }
}

test("exhaustive BFS checks glyph reservations, draw ownership and upload retries", () => {
  const report = modelCheck<State, Event, Result>({
    name: "GlyphResidency", initial: empty,
    events: s => s.held ? ["samples", "release", "flush", "fail", "evict"] :
      ["samples", "packed", "flush", "fail", "evict"],
    step,
    transitionInvariants: [{
      name: "two keys reserve once across samples and packed draws",
      check: (s, e, r) => r.prepared === (s.phase === "absent" && (e === "packed" || e === "samples") ? 2 : 0),
      fault: (_, __, r) => r.prepared ? { ...r, prepared: 4 } : undefined,
    }, {
      name: "one query per unresolved face run and zero queries on replay",
      check: (_, __, r) => r.batches === Number(r.prepared > 0),
      fault: (_, __, r) => r.prepared ? { ...r, batches: r.prepared } : undefined,
    }, {
      name: "the page owns one reference per committed occurrence",
      check: (s, e, r) => r.references === ((s.held && e !== "release") || e === "packed" ? 4 : 0),
      fault: (_, __, r) => r.references ? { ...r, references: 2 } : undefined,
    }, {
      name: "only an acknowledged flush publishes pending cells",
      check: (s, e, r) => r.uploaded === (e === "flush" && s.phase === "pending" ? 1 : 0),
      fault: (s, e, r) => s.phase === "resident" && e === "flush" ? { ...r, uploaded: 1 } : undefined,
    }, {
      name: "retry preserves dirty work and release cancels uncommitted cells on eviction",
      check(s, e, r) {
        const dirty = s.phase === "pending" ? e !== "flush" && !(e === "evict" && !s.held) :
          s.phase === "absent" && (e === "samples" || e === "packed")
        return r.retried === Number(dirty)
      },
      fault: (s, e, r) => s.phase === "pending" && e === "fail" ? { ...r, retried: 0 } : undefined,
    }, {
      name: "only idle allocated pages can be reclaimed",
      check: (s, e, r) => r.freed === Number(e === "evict" && !s.held && s.phase !== "absent"),
      fault: (s, e, r) => e === "evict" && s.held ? { ...r, freed: 1 } : undefined,
    }],
  })
  expect([report.states, report.transitions, report.controls.length]).toEqual([5, 25, 6])
})
