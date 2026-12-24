import type { Bounds, Child, Clipboard, PaintShader, ReadonlySignal, ShortcutSource, Size, ViewHost, Theme, VideoHost } from "@sunglint/ui"
import {
  AnnouncerContext, ClipboardContext, LocaleContext, SafeAreaContext, StorageContext, VideoContext, createComponent, createLocale, createSafeArea, createScene, defaultSceneWasmUrl, detectSystemLocale,
  reserveTitleBarHeight,
  type Announcer, type EditorTextServices, type FrameStats, type MountedScene, type SceneInput, type SceneInteraction,
  type SharedSceneBackend, type StateStorage,
} from "@sunglint/ui/host"
import { WasmSceneCore, type SceneWasmSource } from "../scene-wasm"
import { darkTheme } from "@sunglint/tailwind"
import { CanvasFocus, PointerInput, createEditContextHost, createTextareaHost } from "../input"
import { ImageRasterizer, WebGlyphRenderer, Presenter, createTextureAtlas } from "../render"
import { createWebText } from "../text"
import { WebGPUUnavailableError } from "../render/gpu"
import type { WebGL2Shaders } from "../render/webgl2"
import { WebAccessibility } from "./accessibility"
import { createWebClipboard } from "./clipboard"
import { WebOverlaySurface } from "./overlay-surface"
import { watchSafeArea } from "./safe-area"
import { createWebStorage } from "./storage"
import { createWebVideoHost, type WebVideoHost } from "./video"

export type { FrameStats } from "@sunglint/ui/host"

export interface MountOptions {
  /** Defaults to WebGPU. Auto prefers WebGPU and falls back to WebGL2 when the device or canvas context is unavailable. */
  backend?: "auto" | "webgpu" | "webgl2"
  /** Generated WebGL2 programs, optionally loaded only when WebGL2 is selected. */
  webgl2?: WebGL2Shaders | (() => Promise<WebGL2Shaders>)
  /** Render overlays on a transparent layer that can extend beyond the canvas, within the page viewport. */
  overlayOutpaint?: boolean
  /** Share a single page-level WebGPU device and base pipelines across multiple embedded canvases. */
  sharedDevice?: boolean
  /** Suspend frame scheduling while the canvas is scrolled outside the viewport (uses IntersectionObserver when available). */
  suspendWhenHidden?: boolean
  /** Skip safe-area / viewport-inset tracking (used by embedded widgets). */
  disableSafeArea?: boolean
  /** The theme for this canvas. Defaults to darkTheme from @sunglint/tailwind. */
  theme?: ReadonlySignal<Theme>
  /** Active BCP 47 locale tag for this canvas. Defaults to the browser's language. */
  locale?: ReadonlySignal<string>
  storage?: StateStorage
  /** Custom clipboard backend override. Defaults to the browser Async Clipboard API. */
  clipboard?: Clipboard
  /** Custom video backend override. Defaults to the browser HTMLVideoElement GPU host. */
  video?: VideoHost
  /** Stable storage ID for this canvas. Defaults to the canvas element ID or "main". */
  sceneId?: string
  /** Minimum title-bar safe area in CSS pixels. */
  titleBarHeight?: number | ReadonlySignal<number | undefined>
  shaders?: readonly PaintShader[]
  /** Shortcuts for the focused canvas. */
  shortcuts?: ShortcutSource
  /** CSS touch-action applied to the canvas (for example `"none"` for gesture-heavy surfaces). */
  touchAction?: string
  /** Surface clear color override. */
  clearColor?: string
  /** Enable alpha-transparent canvas compositing (`alphaMode: "premultiplied"` and transparent clear). */
  transparent?: boolean
  /** Called whenever measured root content size changes (used by auto-height embedded widgets). */
  onContentSize?: (size: Readonly<Size>) => void
  /** Called whenever `WindowDragRegion` geometry changes (used by frameless window hosts and desktop simulators). */
  onWindowDragRegions?: (regions: readonly Bounds[], size: Readonly<Size>, scale: number) => void
  /** Optional caller-managed zero-callback shared SoA scene backend (e.g. `WasmSceneCore`). */
  sharedBackend?: SharedSceneBackend
  /**
   * Optional single-threaded `sunglint-scene-core.wasm` URL, `WebAssembly.Module`, or raw bytes.
   * Loaded once per URL and instantiated per scene without `SharedArrayBuffer` or COOP/COEP headers.
   */
  sceneWasm?: SceneWasmSource | false
  onFrame?: (stats: FrameStats) => void
  onError?: (error: unknown) => void
}

export interface MountedView {
  readonly backend: "webgpu" | "webgl2"
  readonly sceneBackend: "wasm" | "js"
  readonly adapter?: GPUAdapterInfo
  update: MountedScene["update"]
  dispose(): void
}

async function createPresenter(
  canvas: HTMLCanvasElement, { backend = "webgpu", shaders = [], webgl2, sharedDevice, transparent }: MountOptions, overlayCanvas?: HTMLCanvasElement,
) {
  if (backend !== "webgl2") {
    try {
      return await Presenter.create(canvas, shaders, overlayCanvas, { sharedDevice, transparent })
    } catch (error) {
      if (backend !== "auto" || !webgl2 || !(error instanceof WebGPUUnavailableError)) throw error
    }
  }
  if (!webgl2) throw new Error("WebGL2 requires generated shader programs.")
  const [{ WebGL2Presenter }, programs] = await Promise.all([
    import("../render/webgl2"), typeof webgl2 === "function" ? webgl2() : webgl2,
  ])
  return WebGL2Presenter.create(canvas, programs, shaders, overlayCanvas, { transparent })
}

const DEFAULT_SCENE_WASM_URL = defaultSceneWasmUrl() as URL | undefined

export function mount(canvas: HTMLCanvasElement, view: () => Child, options?: MountOptions & { backend?: "webgpu" }):
  Promise<MountedView & { readonly backend: "webgpu"; readonly adapter: GPUAdapterInfo }>
export function mount(canvas: HTMLCanvasElement, view: () => Child, options?: MountOptions): Promise<MountedView>
/** `view` is a factory: host nodes can only be created while the scene mounts it. */
export async function mount(canvas: HTMLCanvasElement, view: () => Child, options: MountOptions = {}): Promise<MountedView> {
  const overlay = options.overlayOutpaint ? new WebOverlaySurface(canvas) : undefined
  const wasmSource = options.sceneWasm === false ? undefined : (options.sceneWasm ?? DEFAULT_SCENE_WASM_URL)
  const [presenter, ownedSharedBackend] = await Promise.all([
    createPresenter(canvas, options, overlay?.canvas),
    !options.sharedBackend && wasmSource
      ? WasmSceneCore.fromSource(wasmSource)
      : Promise.resolve(undefined),
  ])
  const sharedBackend: SharedSceneBackend | undefined = options.sharedBackend ?? ownedSharedBackend
  const gpu = presenter instanceof Presenter ? presenter : undefined
  const webgl = presenter instanceof Presenter ? undefined : presenter
  const { fonts, location, defaultView } = canvas.ownerDocument
  const sceneId = options.sceneId ?? (canvas.id || "main")
  const storage = options.storage ?? createWebStorage(defaultView, location?.pathname ?? "")
  const clipboard = options.clipboard ?? createWebClipboard(defaultView)
  const ownedVideoHost: WebVideoHost | undefined = options.video ? undefined : createWebVideoHost(presenter, canvas.ownerDocument)
  const videoHost: VideoHost = options.video ?? ownedVideoHost!
  const storageScope = { storage, sceneId }
  let scene: MountedScene | undefined
  let textEngine: { dispose?(): void } | undefined
  let accessibility: WebAccessibility | undefined
  let observer: ResizeObserver | undefined
  let intersection: IntersectionObserver | undefined
  let media: MediaQueryList | undefined
  let safeAreaWatch: ReturnType<typeof watchSafeArea> | undefined
  let unwatchContext: (() => void) | undefined
  let renderSuspended = false
  let hiddenSuspended = false
  let nextFrame: FrameRequestCallback | undefined
  let frameRequest: number | undefined
  const safeArea = createSafeArea()
  const contentSafeArea = {
    get() {
      const height = options.titleBarHeight
      return reserveTitleBarHeight(safeArea.get(), typeof height === "number" ? height : height?.get())
    },
  }
  const systemLocale = options.locale ? undefined : createLocale(detectSystemLocale())
  const activeLocale = options.locale ?? systemLocale!
  const languageChanged = () => systemLocale?.set(detectSystemLocale())

  function watchScale(): void {
    media?.removeEventListener("change", watchScale)
    media = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    media.addEventListener("change", watchScale)
    scene?.requestFrame()
  }

  function fontsChanged(): void {
    scene?.invalidateText()
  }

  function deviceError(event: GPUUncapturedErrorEvent): void {
    scene?.fail(new Error(event.error.message))
  }

  function scheduleFrame(): void {
    if (!renderSuspended && !hiddenSuspended && (nextFrame || overlay?.active) && frameRequest === undefined) {
      frameRequest = requestAnimationFrame(runFrame)
    }
  }

  function runFrame(now: number): void {
    frameRequest = undefined
    if (renderSuspended || hiddenSuspended || webgl?.contextLost) return
    // While an overlay is active, follow CSS layout and transform changes even when the scene is idle.
    if (overlay?.active && overlay.position()) {
      accessibility?.position()
      scene?.requestFrame()
    }
    const draw = nextFrame
    nextFrame = undefined
    draw?.(now)
    scheduleFrame()
  }

  function cancelFrame(): void {
    if (frameRequest !== undefined) cancelAnimationFrame(frameRequest)
    frameRequest = undefined
    nextFrame = undefined
  }

  const previousTouchAction = options.touchAction !== undefined
    ? { value: canvas.style.touchAction, priority: canvas.style.getPropertyPriority("touch-action") }
    : undefined
  if (options.touchAction !== undefined) canvas.style.touchAction = options.touchAction

  function unwatch(): void {
    cancelFrame()
    if (previousTouchAction !== undefined) {
      canvas.style.setProperty("touch-action", previousTouchAction.value, previousTouchAction.priority)
    }
    observer?.disconnect()
    intersection?.disconnect()
    safeAreaWatch?.dispose()
    safeAreaWatch = undefined
    media?.removeEventListener("change", watchScale)
    if (systemLocale) defaultView?.removeEventListener("languagechange", languageChanged)
    fonts.removeEventListener("loadingdone", fontsChanged)
    gpu?.device.removeEventListener("uncapturederror", deviceError)
    unwatchContext?.()
    overlay?.dispose()
  }

  function dispose(): void {
    unwatch()
    ownedVideoHost?.dispose()
    try {
      if (scene) scene.dispose()
      else presenter.dispose()
    } finally {
      textEngine?.dispose?.()
      ownedSharedBackend?.dispose()
      accessibility?.dispose()
    }
  }

  try {
    const text = createWebText(fonts)
    textEngine = text
    const atlas = createTextureAtlas(presenter)
    const lineTextures = new WebGlyphRenderer(presenter, atlas, text.clusters)
    const imageTextures = new ImageRasterizer(presenter, atlas)
    const mirror = accessibility = new WebAccessibility(canvas, action => scene?.performAccessibility(action) ?? false)
    const mounted = createScene({
      sharedBackend,
      viewport: () => ({ width: canvas.clientWidth, height: canvas.clientHeight, scale: window.devicePixelRatio || 1 }),
      overlayViewport: overlay && (() => overlay.viewport()),
      fitOverlaySurface: overlay !== undefined,
      onOverlaySurface: overlay && (state => overlay.update(state)),
      requestFrame(callback) {
        nextFrame = callback
        scheduleFrame()
        return cancelFrame
      },
      presenter,
      text,
      lineTextures,
      imageTextures,
      connectInput: (interaction, fail) => connectInput(canvas, text, mirror, interaction, fail, options.shortcuts, overlay),
      accessibility: { updateIntervalMs: 1_000 },
      onAccessibility: nodes => mirror.update(nodes),
      onAnnounce: (message, politeness) => mirror.announce(message, politeness),
      theme: options.theme ?? { get: () => darkTheme },
      clearColor: (options.clearColor ?? (options.transparent ? "#00000000" : undefined)) as `#${string}` | undefined,
      onContentSize: options.onContentSize,
      onWindowDragRegions: options.onWindowDragRegions,
      onFrame: options.onFrame,
      onError(error) {
        unwatch()
        mirror.dispose()
        if (options.onError) options.onError(error)
        else console.error(error)
      },
    })
    scene = mounted
    overlay?.attach(mirror.root, () => mounted.requestFrame())
    if (gpu) {
      gpu.device.addEventListener("uncapturederror", deviceError)
      void gpu.device.lost.then(info => {
        mounted.fail(new Error(`WebGPU device lost: ${info.message || info.reason}`))
      })
    }
    if (webgl) {
      const contextLost = (event: Event) => {
        event.preventDefault()
        renderSuspended = true
      }
      const contextRestored = () => {
        try {
          webgl.restore()
          lineTextures.clearTextures()
          imageTextures.clearTextures()
          ownedVideoHost?.clearTextures()
          mounted.invalidateTextures()
          renderSuspended = false
          scheduleFrame()
        } catch (error) {
          if (!webgl.contextLost) mounted.fail(error)
        }
      }
      const contextTarget = webgl.contextTarget
      contextTarget.addEventListener("webglcontextlost", contextLost)
      contextTarget.addEventListener("webglcontextrestored", contextRestored)
      unwatchContext = () => {
        contextTarget.removeEventListener("webglcontextlost", contextLost)
        contextTarget.removeEventListener("webglcontextrestored", contextRestored)
      }
    }
    const announce: Announcer = (message, politeness = "polite") => mounted.announce(message, politeness)
    // Providers read their children lazily, so the view is created inside their owners and sees the context.
    const update: MountedView["update"] = (child, options) => {
      mounted.update(() => createComponent(StorageContext.Provider, {
        value: storageScope,
        get children() {
          return createComponent(ClipboardContext.Provider, {
            value: clipboard,
            get children() {
              return createComponent(AnnouncerContext.Provider, {
                value: announce,
                get children() {
                  return createComponent(SafeAreaContext.Provider, {
                    value: contentSafeArea,
                    get children() {
                      return createComponent(VideoContext.Provider, {
                        value: videoHost,
                        get children() {
                          return createComponent(LocaleContext.Provider, { value: activeLocale, get children() { return child() } })
                        },
                      })
                    },
                  })
                },
              })
            },
          })
        },
      }), options)
    }
    if (systemLocale) defaultView?.addEventListener("languagechange", languageChanged)
    if (!options.disableSafeArea) {
      safeAreaWatch = watchSafeArea(canvas, insets => safeArea.update(insets))
    }
    update(view)
    observer = new ResizeObserver(() => {
      mirror.position()
      safeAreaWatch?.refresh()
      mounted.requestFrame()
    })
    observer.observe(canvas)
    if (options.suspendWhenHidden && typeof IntersectionObserver === "function") {
      intersection = new IntersectionObserver(entries => {
        const visible = entries.some(entry => entry.isIntersecting)
        if (visible === !hiddenSuspended) return
        hiddenSuspended = !visible
        if (!hiddenSuspended) {
          scheduleFrame()
          mounted.requestFrame()
        } else if (frameRequest !== undefined) {
          cancelAnimationFrame(frameRequest)
          frameRequest = undefined
        }
      }, { rootMargin: "200px 0px" })
      intersection.observe(canvas)
    }
    fonts.addEventListener("loadingdone", fontsChanged)
    watchScale()
    return {
      backend: gpu ? "webgpu" : "webgl2",
      sceneBackend: sharedBackend ? "wasm" : "js",
      adapter: gpu?.adapter,
      update,
      dispose,
    }
  } catch (error) {
    try {
      dispose()
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "The canvas could not mount or finish cleanup.")
    }
    throw error
  }
}

function connectInput(
  canvas: HTMLCanvasElement, text: EditorTextServices, mirror: WebAccessibility,
  scene: SceneInteraction, fail: (error: unknown) => void, shortcuts?: ShortcutSource, overlay?: WebOverlaySurface,
): SceneInput {
  const focus = new CanvasFocus(canvas, scene, fail, shortcuts)
  const pointer = new PointerInput(canvas, scene, fail, mirror.root, () => focus.clearFocus(), overlay)
  mirror.connectPointer()
  return {
    pointer,
    focus,
    viewHost(node, bounds, transformBounds) {
      const registerFocus: ViewHost["registerFocus"] = target => focus.register(node, target)
      const toClient = (box: Bounds): Bounds => {
        const rect = canvas.getBoundingClientRect()
        const sx = rect.width / Math.max(1, canvas.clientWidth)
        const sy = rect.height / Math.max(1, canvas.clientHeight)
        return { x: rect.left + box.x * sx, y: rect.top + box.y * sy,
          width: box.width * sx, height: box.height * sy }
      }
      const coordinates = {
        clientBounds: () => toClient(bounds()),
        toClientBounds: transformBounds && ((box: Bounds) => toClient(transformBounds(box))),
      }
      return {
        ...coordinates,
        text,
        textInput: createEditContextHost(canvas, registerFocus, coordinates) ??
          createTextareaHost(canvas, focus, registerFocus, coordinates, fail),
        registerFocus,
        isFocused: () => focus.hasSurfaceFocus(),
      }
    },
    openLink(href) {
      const document = canvas.ownerDocument
      let url: URL
      try { url = new URL(href, document.baseURI) } catch { return }
      if (["https:", "http:", "mailto:", "tel:"].includes(url.protocol)) {
        document.defaultView?.open(url.href, "_blank", "noopener,noreferrer")
      }
    },
  }
}
