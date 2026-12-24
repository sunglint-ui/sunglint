import { expect, spyOn, test } from "bun:test"
import { ThemeContext, createLocale, signal, useContext, useLocale, type Child } from "@sunglint/ui"
import { FineTree, LocaleContext, createComponent } from "@sunglint/ui/host"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { runWebApplication, type WebApplication } from "../src/host/application"
import * as webMount from "../src/host/mount"

test("web reload mounts under the incoming options and restores the previous ones on failure", async () => {
  class Canvas {
    ownerDocument = { location: { pathname: "/" }, defaultView: null }
  }
  const oldDocument = globalThis.document
  const oldCanvas = globalThis.HTMLCanvasElement
  const canvas = new Canvas()
  globalThis.document = { querySelector: () => canvas } as unknown as Document
  globalThis.HTMLCanvasElement = Canvas as unknown as typeof HTMLCanvasElement
  const mount = spyOn(webMount, "mount").mockImplementation(async (_canvas, view, options) => {
    const tree = new FineTree()
    function update(next: () => Child, { reload = false } = {}): void {
      const root = () => createComponent(LocaleContext.Provider, {
        value: options!.locale!,
        get children() { return next() },
      })
      if (reload) tree.reload(root, options!.theme)
      else tree.mount(root, options!.theme)
    }
    update(view)
    return { backend: "webgpu" as const, adapter: {} as GPUAdapterInfo, update, dispose: () => tree.dispose() }
  })
  const seen: [string, string][] = []
  function applications(locale: string, theme: typeof darkTheme, broken = false) {
    const application: WebApplication = {
      canvas: "#app",
      setup() {
        return {
          options: { theme: signal(theme), locale: createLocale(locale) },
          view() {
            seen.push([useLocale()().locale, useContext(ThemeContext).get().mode])
            if (broken) throw new Error("Web view setup failed")
            return null
          },
        }
      },
    }
    return { web: async () => ({ default: application }) }
  }

  let app: Awaited<ReturnType<typeof runWebApplication>>
  try {
    app = await runWebApplication(applications("en", darkTheme))
    expect(app).toBeDefined()
    await expect(app!.reload(applications("ja", lightTheme))).resolves.toBe(true)
    await expect(app!.reload(applications("de", darkTheme, true))).rejects.toThrow("Web view setup failed")
    expect(seen).toEqual([["en", "dark"], ["ja", "light"], ["de", "dark"], ["ja", "light"]])
  } finally {
    app?.dispose()
    mount.mockRestore()
    globalThis.document = oldDocument
    globalThis.HTMLCanvasElement = oldCanvas
  }
})

test("web reload ignores inline webgl2 loader changes while running on WebGPU, but remounts on WebGL2", async () => {
  class Canvas {
    ownerDocument = { location: { pathname: "/" }, defaultView: null }
  }
  const oldDocument = globalThis.document
  const oldCanvas = globalThis.HTMLCanvasElement
  const canvas = new Canvas()
  globalThis.document = { querySelector: () => canvas } as unknown as Document
  globalThis.HTMLCanvasElement = Canvas as unknown as typeof HTMLCanvasElement
  let activeBackend: "webgpu" | "webgl2" = "webgpu"
  const mount = spyOn(webMount, "mount").mockImplementation(async () => ({
    backend: activeBackend,
    adapter: activeBackend === "webgpu" ? ({} as GPUAdapterInfo) : undefined,
    update() {},
    dispose() {},
  }))
  const makeApp = () => ({
    web: async () => ({
      default: {
        canvas: "#app",
        setup: () => ({
          options: { backend: "auto" as const, webgl2: async () => ({}) as never },
          view: () => null,
        }),
      } satisfies WebApplication,
    }),
  })
  let webgpuApp: Awaited<ReturnType<typeof runWebApplication>>
  let webgl2App: Awaited<ReturnType<typeof runWebApplication>>
  try {
    activeBackend = "webgpu"
    webgpuApp = await runWebApplication(makeApp())
    await expect(webgpuApp!.reload(makeApp())).resolves.toBe(true)

    activeBackend = "webgl2"
    webgl2App = await runWebApplication(makeApp())
    await expect(webgl2App!.reload(makeApp())).resolves.toBe(false)
  } finally {
    webgpuApp?.dispose()
    webgl2App?.dispose()
    mount.mockRestore()
    globalThis.document = oldDocument
    globalThis.HTMLCanvasElement = oldCanvas
  }
})

test("runWebApplication aligns focus, visibilitychange, beforeunload veto, and pagehide cleanup", async () => {
  const docTarget = new EventTarget()
  const winTarget = new EventTarget()
  let visibilityState: DocumentVisibilityState = "visible"
  const fakeDoc = Object.assign(docTarget, {
    location: { pathname: "/app" },
    hasFocus: () => true,
    defaultView: winTarget,
  })
  Object.defineProperty(fakeDoc, "visibilityState", {
    configurable: true,
    get: () => visibilityState,
  })
  class Canvas {
    ownerDocument = fakeDoc
  }
  const oldDocument = globalThis.document
  const oldCanvas = globalThis.HTMLCanvasElement
  const canvas = new Canvas()
  globalThis.document = { querySelector: () => canvas } as unknown as Document
  globalThis.HTMLCanvasElement = Canvas as unknown as typeof HTMLCanvasElement

  let mountDisposed = 0
  let setupDisposed = 0
  let allowUnload = false
  const log: string[] = []
  const mount = spyOn(webMount, "mount").mockImplementation(async () => ({
    backend: "webgpu" as const,
    adapter: {} as GPUAdapterInfo,
    update() {},
    dispose() { mountDisposed++ },
  }))

  let app: Awaited<ReturnType<typeof runWebApplication>>
  try {
    app = await runWebApplication({
      web: async () => ({
        default: {
          canvas: "#app",
          setup: () => ({
            view: () => null,
            onActivate: active => log.push(`active:${active}`),
            onVisibilityChange: visible => log.push(`visible:${visible}`),
            onBeforeUnload: () => {
              log.push(`beforeunload:${allowUnload}`)
              return allowUnload
            },
            onPageHide: persisted => log.push(`pagehide:${persisted}`),
            dispose: () => { setupDisposed++ },
          }),
        } satisfies WebApplication,
      }),
    })

    expect(app!.active.get()).toBe(true)
    expect(app!.visible.get()).toBe(true)

    winTarget.dispatchEvent(new Event("blur"))
    expect(app!.active.get()).toBe(false)
    expect(app!.visible.get()).toBe(true)

    visibilityState = "hidden"
    docTarget.dispatchEvent(new Event("visibilitychange"))
    expect(app!.visible.get()).toBe(false)
    expect(app!.active.get()).toBe(false)

    visibilityState = "visible"
    docTarget.dispatchEvent(new Event("visibilitychange"))
    winTarget.dispatchEvent(new Event("focus"))
    expect(app!.visible.get()).toBe(true)
    expect(app!.active.get()).toBe(true)

    // beforeunload veto calls preventDefault()
    const unloadVeto = new Event("beforeunload", { cancelable: true })
    winTarget.dispatchEvent(unloadVeto)
    expect(unloadVeto.defaultPrevented).toBe(true)

    allowUnload = true
    const unloadAllowed = new Event("beforeunload", { cancelable: true })
    winTarget.dispatchEvent(unloadAllowed)
    expect(unloadAllowed.defaultPrevented).toBe(false)

    // Persisted pagehide (bfcache) notifies without disposing
    const bfcacheHide = Object.assign(new Event("pagehide"), { persisted: true })
    winTarget.dispatchEvent(bfcacheHide)
    expect(setupDisposed).toBe(0)
    expect(mountDisposed).toBe(0)

    // Non-persisted pagehide disposes both setup and mounted scene
    const finalHide = Object.assign(new Event("pagehide"), { persisted: false })
    winTarget.dispatchEvent(finalHide)
    expect(setupDisposed).toBe(1)
    expect(mountDisposed).toBe(1)

    expect(log).toEqual([
      "active:false",
      "visible:false",
      "visible:true",
      "active:true",
      "beforeunload:false",
      "beforeunload:true",
      "pagehide:true",
      "pagehide:false",
    ])
  } finally {
    app?.dispose()
    mount.mockRestore()
    globalThis.document = oldDocument
    globalThis.HTMLCanvasElement = oldCanvas
  }
})
