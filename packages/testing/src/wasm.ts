import { createDefaultSharedSceneBackend, loadDefaultWasmSceneModule, type WasmSceneCore } from "@sunglint/ui/host"

/**
 * Process-wide cached `WebAssembly.Module` for `sunglint-scene-core.wasm`.
 */
export function loadSceneCoreModule(): ReturnType<typeof loadDefaultWasmSceneModule> {
  return loadDefaultWasmSceneModule()
}

/**
 * Synchronously instantiate a fresh single-threaded `WasmSceneCore` backed by Rust
 * `sunglint-scene-core` (~0.1 ms per instance using the cached compiled module).
 */
export function createHeadlessSceneBackend(): WasmSceneCore {
  return createDefaultSharedSceneBackend()
}
