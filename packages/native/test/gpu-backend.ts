import { D3D12Presenter } from "../src/d3d12"
import { loadD3D12Addon, loadMetalAddon, loadVulkanAddon } from "../src/gpu/addon"
import { MetalPresenter } from "../src/metal"
import { VulkanPresenter } from "../src/vulkan"

const { platform } = process

/** The presenter for the platform running the tests. */
export const Presenter = platform === "win32" ? D3D12Presenter : platform === "darwin" ? MetalPresenter : VulkanPresenter
export const loadGpuAddon = () =>
  platform === "win32" ? loadD3D12Addon() : platform === "darwin" ? loadMetalAddon() : loadVulkanAddon()
