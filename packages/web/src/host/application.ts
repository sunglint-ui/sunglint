import { batch, createLocale, detectSystemLocale, signal, type Child, type ReadonlySignal } from "@sunglint/ui"
import { darkTheme } from "@sunglint/tailwind"
import { loadApplication, type Applications } from "@sunglint/ui/application"
import { readShortcuts, type StateStorage } from "@sunglint/ui/host"
import { mount, type MountedView, type MountOptions } from "./mount"
import { createWebStorage } from "./storage"

export interface WebApplication {
  canvas: string
  /** Stable namespace for saved settings. Defaults to the page path and canvas selector. */
  storageId?: string
  setup(canvas: HTMLCanvasElement, storage: StateStorage): {
    /** Builds the root view. It runs while the scene mounts, so host nodes are created inside it. */
    view: () => Child
    options?: Omit<MountOptions, "storage">
    /** Called when the page moves between foreground (`true`) and background (`false`). */
    onActivate?(active: boolean): void
    /** Called when document visibility changes (`document.visibilityState !== "hidden"`). */
    onVisibilityChange?(visible: boolean): void
    /** Intercept page unload (`beforeunload`). Return `false` to trigger the browser leave confirmation. */
    onBeforeUnload?(): boolean | void
    /** Called when the page is being hidden or unloaded (`pagehide`). */
    onPageHide?(persisted: boolean): void
    dispose?(): void
  }
}

type WebApplications = Applications<"web", WebApplication>

function storageIdFor(application: WebApplication, page: string): string {
  return application.storageId ?? JSON.stringify([page, application.canvas])
}

export interface MountedApplication extends MountedView {
  /** Reactive foreground activation state (`visible` && window focused). */
  readonly active: ReadonlySignal<boolean>
  /** Reactive document visibility state (`document.visibilityState !== "hidden"`). */
  readonly visible: ReadonlySignal<boolean>
  reload(applications: WebApplications): Promise<boolean>
}

export async function runWebApplication(applications: WebApplications): Promise<MountedApplication | undefined> {
  let application = await loadApplication(applications, "web")
  const element = document.querySelector(application.canvas)
  if (!(element instanceof HTMLCanvasElement)) {
    throw new Error(`The web Application could not find a canvas at "${application.canvas}".`)
  }
  const canvas = element
  const page = canvas.ownerDocument.location?.pathname ?? ""
  const storageId = storageIdFor(application, page)
  const storage = createWebStorage(canvas.ownerDocument.defaultView, storageId)

  let setup: ReturnType<WebApplication["setup"]> | undefined
  let mountedHandle: MountedView | undefined
  let disposed = false
  const doc = canvas.ownerDocument
  const defaultView = doc.defaultView
  const systemLocale = createLocale(detectSystemLocale())
  const isVisible = () => doc.visibilityState !== "hidden"
  let windowFocused = typeof doc.hasFocus === "function" ? doc.hasFocus() : true
  const visible = signal(isVisible())
  const active = signal(visible.get() && windowFocused)

  const syncLifecycle = () => {
    if (disposed) return
    const nextVisible = isVisible()
    const nextActive = nextVisible && windowFocused
    const visibleChanged = visible.get() !== nextVisible
    const activeChanged = active.get() !== nextActive
    if (!visibleChanged && !activeChanged) return
    batch(() => {
      if (visibleChanged) visible.set(nextVisible)
      if (activeChanged) active.set(nextActive)
    })
    if (visibleChanged) setup?.onVisibilityChange?.(nextVisible)
    if (activeChanged) setup?.onActivate?.(nextActive)
  }
  const languageChanged = () => systemLocale.set(detectSystemLocale())
  const visibilityChanged = () => syncLifecycle()
  const windowFocus = () => { windowFocused = true; syncLifecycle() }
  const windowBlur = () => { windowFocused = false; syncLifecycle() }
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (disposed) return
    if (setup?.onBeforeUnload?.() === false) {
      event.preventDefault()
      try { event.returnValue = "" } catch {}
    }
  }
  const pageHide = (event: PageTransitionEvent) => {
    if (disposed) return
    const persisted = Boolean(event.persisted)
    setup?.onPageHide?.(persisted)
    if (!persisted) {
      try { disposeSetup() } finally { mountedHandle?.dispose() }
    }
  }
  defaultView?.addEventListener?.("languagechange", languageChanged)
  defaultView?.addEventListener?.("focus", windowFocus)
  defaultView?.addEventListener?.("blur", windowBlur)
  defaultView?.addEventListener?.("beforeunload", beforeUnload)
  defaultView?.addEventListener?.("pagehide", pageHide)
  doc.addEventListener?.("visibilitychange", visibilityChanged)
  function disposeSetup(): void {
    if (disposed) return
    disposed = true
    defaultView?.removeEventListener?.("languagechange", languageChanged)
    defaultView?.removeEventListener?.("focus", windowFocus)
    defaultView?.removeEventListener?.("blur", windowBlur)
    defaultView?.removeEventListener?.("beforeunload", beforeUnload)
    defaultView?.removeEventListener?.("pagehide", pageHide)
    doc.removeEventListener?.("visibilitychange", visibilityChanged)
    setup?.dispose?.()
  }

  function fail(error: unknown): void {
    try { disposeSetup() } catch (cause) {
      error = new AggregateError([error, cause], "The web Application could not finish cleanup.")
    }
    canvas.setAttribute("aria-label", error instanceof Error ? error.message : String(error))
    if (setup?.options?.onError) setup.options.onError(error)
    else console.error(error)
  }

  try {
    setup = application.setup(canvas, storage)
    const theme = signal(setup.options?.theme)
    const locale = signal(setup.options?.locale)
    const titleBarHeight = signal(setup.options?.titleBarHeight)
    const shaders = setup.options?.shaders ?? []
    const backend = setup.options?.backend
    const webgl2 = setup.options?.webgl2
    const overlayOutpaint = setup.options?.overlayOutpaint === true
    const sceneId = setup.options?.sceneId
    const mounted = mountedHandle = await mount(canvas, setup.view, {
      theme: { get: () => theme.get()?.get() ?? darkTheme },
      locale: { get: () => locale.get()?.get() ?? systemLocale.get() },
      titleBarHeight: { get() {
        const height = titleBarHeight.get()
        return typeof height === "number" ? height : height?.get()
      } },
      shortcuts: { get: () => readShortcuts(setup?.options?.shortcuts) },
      shaders, storage, clipboard: setup.options?.clipboard, sceneId, backend, webgl2, overlayOutpaint,
      onFrame: stats => setup?.options?.onFrame?.(stats),
      onError: fail,
    })
    function update(next: ReturnType<WebApplication["setup"]>, reload = false): void {
      batch(() => {
        setup = next
        theme.set(next.options?.theme)
        locale.set(next.options?.locale)
        titleBarHeight.set(next.options?.titleBarHeight)
        mounted.update(next.view, { reload })
      })
    }
    return {
      ...mounted,
      active,
      visible,
      async reload(applications) {
        const next = await loadApplication(applications, "web")
        if (disposed || document.querySelector(next.canvas) !== canvas || storageIdFor(next, page) !== storageId) return false
        setup?.dispose?.()
        setup = undefined
        function restore(): void {
          setup?.dispose?.()
          update(application.setup(canvas, storage), true)
        }
        try {
          const candidate = next.setup(canvas, storage)
          setup = candidate
          const candidateShaders = candidate.options?.shaders ?? []
          if (sceneId === candidate.options?.sceneId && backend === candidate.options?.backend &&
              overlayOutpaint === (candidate.options?.overlayOutpaint === true) &&
              (mounted.backend !== "webgl2" || webgl2 === candidate.options?.webgl2) &&
              shaders.length === candidateShaders.length && shaders.every((shader, index) => shader.id === candidateShaders[index].id)) {
            update(candidate, true)
            application = next
            return true
          }
        } catch (error) {
          restore()
          throw error
        }
        restore()
        return false
      },
      dispose() {
        try { disposeSetup() } finally { mounted.dispose() }
      },
    }
  } catch (error) {
    fail(error)
  }
}
