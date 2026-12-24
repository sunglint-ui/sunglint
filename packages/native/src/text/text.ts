import {
  ClusterLayout, ClusterRenderer, DecimalRuns, GlyphRenderer, WordRuns, type AtlasRegion, type LineTextures,
  type TextLayoutEngine,
} from "@sunglint/ui/host"
import type { NativeGlyphAddon, NativeTextAddon, NativeTextFont } from "../gpu/addon"
import { defaultNativeFont, parseNativeFont } from "./font"
import { GlyphAtlas } from "../gpu/glyph-atlas"
import { NativeLazyUniformWrapped, NativeTextCore } from "./native-text-core"
import type { NativePresenter } from "../gpu/native-presenter"

type FontFor = (font: string, locale: string) => NativeTextFont

const fallback = parseNativeFont(defaultNativeFont)!
// Windows using the same native addon share font handles and cache generation.
const fontPools = new WeakMap<NativeTextAddon, NativeFonts>()

class NativeFonts {
  private readonly entries = new Map<string, NativeTextFont>()
  private last?: { font: string; locale: string; face: NativeTextFont }

  generation = 0

  constructor(private readonly addon: NativeTextAddon) {}

  readonly get: FontFor = (font, locale) => {
    const last = this.last
    if (last?.font === font && last.locale === locale) return last.face
    const key = locale.length + ":" + locale + font
    let face = this.entries.get(key)
    if (face) {
      this.entries.delete(key)
      this.entries.set(key, face)
    } else {
      const spec = parseNativeFont(font) ?? fallback
      face = this.addon.createTextFont({ ...spec, locale })
      if (this.entries.size >= 128) this.entries.delete(this.entries.keys().next().value!)
      this.entries.set(key, face)
    }
    this.last = { font, locale, face }
    return face
  }

  clearLocale(locale: string) {
    const prefix = locale.length + ":" + locale
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key)
    }
    if (this.last?.locale === locale) this.last = undefined
  }
}

class NativeGlyphCommands extends GlyphRenderer {
  constructor(readonly glyphs: GlyphAtlas, readonly flush: () => void) { super() }

  private lineMeta = new Float64Array(0)

  // The prepared block and the generic row iterator share glyph residency.
  override emitText: LineTextures["emitText"] = (target, wrapped, font, color, height, lineHeight, scale, revision, previous) => {
    if (wrapped instanceof NativeLazyUniformWrapped && wrapped.rowHeight > 0) {
      const visible = Math.min(wrapped.lineCount, Math.ceil(height / wrapped.rowHeight))
      const needed = visible * 6
      if (needed > this.lineMeta.length) this.lineMeta = new Float64Array(Math.max(needed, this.lineMeta.length * 2))
      if (this.glyphs.emitPreparedTextLines(target, wrapped.handle, wrapped.getRanges(), font, color, 0, visible,
        wrapped.rowHeight, wrapped.baseline, scale, revision, this.lineMeta)) return
    }
    return super.emitText(target, wrapped, font, color, height, lineHeight, scale, revision, previous)
  }

  emitTextLine: LineTextures["emitTextLine"] = (target, text, font, color, x, y, height, scale, revision, box) => {
    if (!this.glyphs.emitTextGlyphs(target, text, font, color, y, height, scale, revision, x, box?.baseline, box)) {
      throw new Error("Unable to resolve text glyphs")
    }
  }

  emitParagraph: LineTextures["emitParagraph"] = (target, line, fragments, x, scale, revision) => {
    if (!this.glyphs.emitGlyphs(target, line, fragments, x, scale, revision)) {
      throw new Error("Unable to resolve paragraph glyphs")
    }
  }

  prune() { this.glyphs.prune() }
  shrink(level: 1 | 2) { this.glyphs.shrink(level) }
  dispose() { this.glyphs.dispose() }
}

export function createNativeText(
  addon: NativeTextAddon,
  presenter: Pick<NativePresenter, "maxTextureDimension2D" | "uploadTexture" | "releaseTexture" | "atlas">,
  getLocale: () => string = () => "",
): {
  text: TextLayoutEngine & { clearCache(): void; readonly cacheGeneration: number; shrinkCache(level: 1 | 2): void }
  lineTextures: LineTextures & { readonly glyphs?: GlyphAtlas; flush(): void; shrink(level: 1 | 2): void }
} {
  const fonts = fontPools.get(addon) ?? new NativeFonts(addon)
  fontPools.set(addon, fonts)
  const fontFor = fonts.get

  const { shapeTextGlyphs, rasterizeGlyph } = addon
  const decimals = new DecimalRuns<NativeTextFont>({
    fontFor: font => fontFor(font, getLocale()),
    measure: (font, value) => addon.measureText(font, value, false, true),
    advance: (font, value) => addon.measureTextWidth(font, value, false, true),
    shape: shapeTextGlyphs && ((font, value) => shapeTextGlyphs(font, value, false)),
  })
  const words = shapeTextGlyphs && addon.prepareGlyphWords
    ? new WordRuns<NativeTextFont>({
        fontFor: font => fontFor(font, getLocale()),
        prepare: addon.prepareGlyphWords,
      })
    : undefined

  const { atlas, maxTextureDimension2D } = presenter
  function store(pixels: Uint8Array, w: number, h: number, gutter = 0): AtlasRegion {
    const id = presenter.uploadTexture(w, h, pixels)
    return { id, allocationPixels: w * h, uv: [gutter / w, gutter / h, 1 - 2 * gutter / w, 1 - 2 * gutter / h],
      release: () => presenter.releaseTexture(id) }
  }

  // Placement can change the storage of a physical glyph, never its shaping
  // or paint. A presenter without region writes owns one texture per glyph.
  const glyphs = shapeTextGlyphs && rasterizeGlyph
    ? new GlyphAtlas(
        addon as NativeGlyphAddon,
        font => fontFor(font, getLocale()),
        { insert(source, w, h) {
          const region = atlas?.insert(source, w, h)
          if (region) return region
          if (source instanceof Uint8Array) return store(source, w, h)
          if (!("plan" in source)) throw new TypeError("Expected a glyph plan")
          const pixels = source.rasterize([source.plan], Uint32Array.of(0, 0, w + 2, h + 2))
          return store(pixels, w + 2, h + 2, 1)
        } },
        Math.min(2048, maxTextureDimension2D) - 2,
        font => addon.measureText(font, " ", false, true),
        decimals,
        words,
      )
    : undefined

  const clusters = glyphs ? undefined : new ClusterLayout(
    (font, text, rtl, kerning) => addon.measureText(fontFor(font, getLocale()), text, rtl, kerning),
    (font, text, rtl) => addon.measureTextCarets?.(fontFor(font, getLocale()), text, rtl),
  )
  const core = new NativeTextCore(addon, fontFor, getLocale, decimals, clusters)
  const lineTextures = glyphs
    ? new NativeGlyphCommands(glyphs, () => atlas?.flush())
    : new class extends ClusterRenderer {
      flush() { atlas?.flush() }
      shrink(level: 1 | 2) { this.prune(level === 2 ? 0 : 1024) }
    }({
      maxTextureDimension2D,
      layout: clusters!,
      upload(paint) {
        if (!addon.rasterizeCluster) throw new Error("Native text host has no glyph rasterizer")
        const pixels = addon.rasterizeCluster({ ...paint, font: fontFor(paint.font, getLocale()) })
        const { width, height } = paint
        const region = atlas?.insert(pixels, width, height) ?? store(pixels, width, height)
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] !== pixels[i + 1] || pixels[i] !== pixels[i + 2]) return { ...region, colored: true }
        }
        return region
      },
    })

  return {
    text: {
      measureText: (font, text, direction) => core.measureText(font, text, direction),
      prepareText: (previous, props, revision) => core.prepareText(previous, props, revision),
      prepareParagraph: (previous, props, revision) => core.prepareParagraph(previous, props, revision),
      wrapEditorText: (paragraph, width, font) => core.wrapEditorText(paragraph, width, font),
      get cacheGeneration() {
        return fonts.generation
      },
      clearCache() {
        fonts.generation++
        fonts.clearLocale(getLocale())
        addon.clearTextCaches?.()
        glyphs?.clearCache()
        core.clear()
      },
      shrinkCache(level: 1 | 2) {
        addon.shrinkTextCaches?.(level)
      },
    },
    lineTextures,
  }
}
