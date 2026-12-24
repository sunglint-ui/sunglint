import type { TessellateContours } from "@sunglint/ui/host/vector-mesh"
import { loadD3D12Addon, loadWindowAddon, type NativeBackend } from "./gpu/addon"
import type { NativeWindow } from "./platform/desktop"
import { NativePresenter, type NativePresenterOptions } from "./gpu/native-presenter"

export type { NativePresenterOptions } from "./gpu/native-presenter"

export class D3D12Presenter extends NativePresenter {
  private constructor(
    backend: NativeBackend,
    tessellateContours: TessellateContours,
    readonly sidebarMaterial = false,
    options?: NativePresenterOptions,
  ) {
    super(backend, tessellateContours, options)
  }

  static supportsSidebarMaterial(): boolean {
    return loadD3D12Addon().createSidebarMaterialOnscreen !== undefined
  }

  static createOffscreen(options?: NativePresenterOptions): D3D12Presenter {
    const addon = loadD3D12Addon()
    return new D3D12Presenter(addon.createOffscreen(), addon.tessellateContours, false, options)
  }

  static createOnscreen(
    window?: Pick<NativeWindow, "id">,
    sidebarMaterial = false,
    options?: NativePresenterOptions,
  ): D3D12Presenter {
    const hwnd = loadWindowAddon("windows").getWindowHandle(window?.id)
    const addon = loadD3D12Addon()
    if (sidebarMaterial && addon.createSidebarMaterialOnscreen) {
      let backend: NativeBackend
      try {
        backend = addon.createSidebarMaterialOnscreen(hwnd)
      } catch (compositionError) {
        try {
          backend = addon.createOnscreen(hwnd)
        } catch (error) {
          throw new AggregateError([compositionError, error], "Could not present to the Windows window.")
        }
        return new D3D12Presenter(backend, addon.tessellateContours, false, options)
      }
      return new D3D12Presenter(backend, addon.tessellateContours, true, options)
    }
    if (options?.layered && addon.createCompositionOnscreen) {
      try {
        return new D3D12Presenter(addon.createCompositionOnscreen(hwnd), addon.tessellateContours, false, options)
      } catch {
        // Fall back to standard HWND swapchain if DirectComposition is unavailable.
      }
    }
    return new D3D12Presenter(addon.createOnscreen(hwnd), addon.tessellateContours, false, options)
  }
}
