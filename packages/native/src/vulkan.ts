import type { TessellateContours } from "@sunglint/ui/host/vector-mesh"
import { loadVulkanAddon, loadWindowAddon, nativePlatform, type LinuxWindowHandle, type NativeBackend } from "./gpu/addon"
import type { NativeWindow } from "./platform/desktop"
import { NativePresenter, type NativePresenterOptions } from "./gpu/native-presenter"

export type { NativePresenterOptions } from "./gpu/native-presenter"

function windowSurface(id: number | undefined) {
  const platform = nativePlatform()
  switch (platform) {
    case "macos": return loadWindowAddon(platform).getMetalSurface(id)
    case "windows": return loadWindowAddon(platform).getWindowHandle(id)
    case "linux": return loadWindowAddon(platform).getWaylandSurface(id)
    case undefined: throw new Error("An onscreen Vulkan presenter requires macOS, Windows or Linux.")
  }
}

export class VulkanPresenter extends NativePresenter {
  private constructor(
    backend: NativeBackend,
    tessellateContours: TessellateContours,
    options?: NativePresenterOptions,
  ) {
    super(backend, tessellateContours, options)
  }

  static createOffscreen(options?: NativePresenterOptions): VulkanPresenter {
    const addon = loadVulkanAddon()
    return new VulkanPresenter(addon.createOffscreen(), addon.tessellateContours, options)
  }

  static createOnscreen(
    window?: Pick<NativeWindow, "id"> | LinuxWindowHandle,
    options?: NativePresenterOptions,
  ): VulkanPresenter {
    const addon = loadVulkanAddon()
    if (window && "kind" in window) {
      return new VulkanPresenter(addon.createOnscreen(window), addon.tessellateContours, options)
    }
    return new VulkanPresenter(addon.createOnscreen(windowSurface(window?.id)), addon.tessellateContours, options)
  }
}
