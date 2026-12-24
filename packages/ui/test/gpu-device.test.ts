import { expect, test } from "bun:test"
import { Rect, useGpuDevice, type GpuDevice } from "../src"
import { createComponent, createScene, gpuInteger, readbackRange, storageTextureFormatCode } from "../src/host"
import { testDark as darkTheme } from "./themes"
import { manualFrames, noInput, noResources, noop } from "./harness"

function makeScene(gpu?: GpuDevice) {
  const clock = manualFrames()
  const scene = createScene({
    ...noResources,
    viewport: () => ({ width: 100, height: 100, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter: { ...noResources.presenter, gpu },
    connectInput: noInput,
    theme: { get: () => darkTheme },
    onError: err => { throw err },
  })
  return { scene, tick: (now = 0) => clock.run(now) }
}

test("useGpuDevice exposes presenter.gpu in mounted scenes and clears on dispose", () => {
  const fakeDevice: GpuDevice = {
    createStorageBuffer: () => 1,
    writeStorageBuffer: noop,
    releaseStorageBuffer: noop,
    createComputePipeline: async () => 1,
    releaseComputePipeline: noop,
    dispatchCompute: async () => {},
    createStorageTexture: () => 1,
    releaseStorageTexture: noop,
    readStorageBuffer: async () => new Uint8Array(4),
    readStorageTexture: async () => new Uint8Array(4),
    getMemoryStats: () => ({ bufferBytes: 0, textureBytes: 0, bufferCount: 0, textureCount: 0 }),
  }

  let observed: (() => GpuDevice | undefined) | undefined
  function Probe() {
    const device = useGpuDevice()
    observed = () => device.get()
    return Rect({ width: 10, height: 10 })
  }

  const headless = makeScene(undefined)
  headless.scene.update(() => createComponent(Probe, {}))
  expect(observed!()).toBeUndefined()
  headless.scene.dispose()

  const gpuScene = makeScene(fakeDevice)
  gpuScene.scene.update(() => createComponent(Probe, {}))
  expect(observed!()).toBe(fakeDevice)
  gpuScene.scene.update(() => createComponent(Probe, {}), { reload: true })
  expect(observed!()).toBe(fakeDevice)
  gpuScene.scene.dispose()
  expect(observed!()).toBeUndefined()
})

test("gpuInteger, readbackRange, and storageTextureFormatCode validate bounds and alignment", () => {
  expect(storageTextureFormatCode("rgba8unorm")).toBe(0)
  expect(storageTextureFormatCode("rgba16float")).toBe(1)
  expect(storageTextureFormatCode("r32float")).toBe(2)
  expect(storageTextureFormatCode("r32uint")).toBe(3)
  expect(() => storageTextureFormatCode("bgra8unorm" as never)).toThrow(RangeError)

  expect(gpuInteger(0, "x")).toBe(0)
  expect(gpuInteger(4, "x", 1, 8)).toBe(4)
  expect(() => gpuInteger(-1, "x")).toThrow(RangeError)
  expect(() => gpuInteger(0, "x", 1)).toThrow(RangeError)
  expect(() => gpuInteger(1.5, "x")).toThrow(RangeError)
  expect(() => gpuInteger(9, "x", 0, 8)).toThrow(RangeError)

  expect(readbackRange(16, 0)).toBe(16)
  expect(readbackRange(16, 4)).toBe(12)
  expect(readbackRange(16, 4, 8)).toBe(8)
  expect(() => readbackRange(16, 2)).toThrow(RangeError)
  expect(() => readbackRange(16, 0, 0)).toThrow(RangeError)
  expect(() => readbackRange(16, 0, 6)).toThrow(RangeError)
  expect(() => readbackRange(16, 12, 8)).toThrow(RangeError)
})
