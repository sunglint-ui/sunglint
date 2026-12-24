import { type ClusterLayout, ClusterRenderer } from "@sunglint/ui/host"
import { drawGlyph, type CanvasAtlas } from "./atlas"
import type { TexturePresenter } from "./texture-presenter"

export class WebGlyphRenderer extends ClusterRenderer {
  constructor(presenter: TexturePresenter, private readonly atlas: CanvasAtlas, layout: ClusterLayout) {
    const surface = new OffscreenCanvas(1, 1)
    const canvas = surface.getContext("2d")!
    if (!canvas) throw new Error("Canvas 2D unavailable for text rasterization.")
    super({
      maxTextureDimension2D: presenter.maxTextureDimension2D,
      layout,
      upload(paint) {
        const { width, height, text } = paint
        // Ordinary masks are drawn once at flush. A possible color glyph
        // needs its coverage mode before the command word is recorded.
        const pictograph = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(text)
        if (!pictograph) {
          const region = atlas.insert({ glyph: paint }, width, height)
          if (region) return region
        }
        surface.width = width
        surface.height = height
        drawGlyph(canvas, paint, 0, 0)
        let colored = false
        if (pictograph) {
          const pixels = canvas.getImageData(0, 0, width, height).data
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i] !== pixels[i + 1] || pixels[i] !== pixels[i + 2]) { colored = true; break }
          }
        }
        const region = pictograph && atlas.insert(surface, width, height)
        if (region) return { ...region, colored }
        const id = presenter.uploadTexture(surface)
        return { id, colored, uv: [0, 0, 1, 1], release: () => presenter.releaseTexture(id) }
      },
    })
  }

  flush(): void { this.atlas.flush() }
}
