import type { TessellateContours } from "@sunglint/ui/host/vector-mesh"
import { loadMetalAddon, loadWindowAddon, type NativeBackend } from "./gpu/addon"
import type { NativeWindow } from "./platform/desktop"
import { NativePresenter, type NativePresenterOptions } from "./gpu/native-presenter"

export type { NativePresenterOptions } from "./gpu/native-presenter"

export class MetalPresenter extends NativePresenter {
  override get partialRedraw(): boolean { return true }

  private constructor(
    backend: NativeBackend,
    tessellateContours: TessellateContours,
    options?: NativePresenterOptions,
  ) {
    super(backend, tessellateContours, options)
  }

  static createOffscreen(options?: NativePresenterOptions): MetalPresenter {
    const addon = loadMetalAddon()
    return new MetalPresenter(addon.createOffscreen(), addon.tessellateContours, options)
  }

  static createOnscreen(window?: Pick<NativeWindow, "id">, options?: NativePresenterOptions): MetalPresenter {
    const surface = loadWindowAddon("macos").getMetalSurface(window?.id)
    const addon = loadMetalAddon()
    return new MetalPresenter(addon.createOnscreen(surface), addon.tessellateContours, options)
  }
}
