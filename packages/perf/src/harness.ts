import { type Child, type Size } from "@sunglint/ui"
import { darkTheme } from "@sunglint/tailwind"
import { createScene, SceneFocus, type FrameStats, type SceneInput } from "@sunglint/ui/host"
// The native services are not package exports, and compare mode runs this harness against older commits,
// so import them by path. These files have existed since before this package.
import { loadWindowAddon } from "../../native/src/gpu/addon"
import { createNativeImages } from "../../native/src/media/images"
import { MetalPresenter } from "../../native/src/metal"
import { tryCreateNativeSceneCore, type NativeSceneCore } from "../../native/src/platform/scene-core"
import { createNativeText } from "../../native/src/text/text"

export interface Viewport extends Size { scale: number }

/** One frame as the scene reported it, plus the GPU time the backend measured once it finished. */
export interface FrameSample {
  readonly stats: FrameStats
  gpuMs?: number
}

const unsupported = (): never => { throw new Error("This benchmark scene uses no native views or links.") }

/** A Metal scene rendered offscreen with real native text and images, driven by a manual clock. */
export class Harness {
  readonly presenter: MetalPresenter
  readonly sharedBackend?: NativeSceneCore
  private viewport: Viewport
  private readonly scene
  private pending?: (now: number) => void
  private now = 0
  private readonly frames: FrameStats[] = []

  constructor(viewport: Viewport) {
    this.viewport = viewport
    const addon = loadWindowAddon("macos")
    this.presenter = MetalPresenter.createOffscreen()
    const services = createNativeText(addon, this.presenter)
    this.sharedBackend = tryCreateNativeSceneCore(addon)
    this.scene = createScene({
      ...services,
      sharedBackend: this.sharedBackend,
      presenter: this.presenter,
      imageTextures: createNativeImages(this.presenter, addon),
      viewport: () => this.viewport,
      requestFrame: callback => {
        this.pending = callback
        return () => { if (this.pending === callback) this.pending = undefined }
      },
      connectInput: (interaction): SceneInput => ({
        focus: new SceneFocus({ isFocused: () => true, focus() {}, blur() {}, wrapTab: true }, interaction),
        pointer: { reconcile() {}, dispose() {} },
        viewHost: unsupported,
        openLink: unsupported,
      }),
      theme: { get: () => darkTheme },
      onFrame: frame => { this.frames.push(frame) },
      onError: error => { throw error },
    })
  }

  /** Run the scene's root factory once in the mounted scene. */
  mount(view: () => Child): void {
    this.scene.update(view)
  }

  /** Change the viewport and schedule a frame, as a window resize would. */
  resize(viewport: Viewport): void {
    this.viewport = viewport
    this.scene.requestFrame()
  }

  /** Advance the clock by one 60 Hz frame and render it. Fails if nothing scheduled a frame. */
  tick(): FrameStats {
    const callback = this.pending
    if (!callback) throw new Error("The scene did not schedule a frame: the step changed nothing that renders.")
    this.pending = undefined
    this.now += 1000 / 60
    const before = this.frames.length
    callback(this.now)
    if (this.frames.length !== before + 1) {
      throw new Error("The scene skipped presenting a frame.")
    }
    return this.frames[before]
  }

  /** Wait for the GPU and return the GPU time of every frame finished since the last call, if Metal reports it. */
  drainGpuTimes(): Float64Array | undefined {
    this.presenter.readPixels()
    const take = (this.presenter as { takeGpuFrameTimes?: () => Float64Array | undefined }).takeGpuFrameTimes
    return take?.call(this.presenter)
  }

  dispose(): void {
    this.scene.dispose()
    this.sharedBackend?.dispose()
  }
}
