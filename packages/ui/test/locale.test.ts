import { expect, test } from "bun:test"
import {
  LocaleContext, Rect, createLocale, detectSystemLocale, localeDirection, matchLocale, observe,
  createRenderEffect, signal, useLocale, type Child,
} from "../src"
import { createComponent, createScene, resolveLocaleInfo } from "../src/host"
import { testLight as lightTheme } from "./themes"
import { focusInput, noResources, noop } from "./harness"


function fixture(view: () => Child) {
  let pending: ((now: number) => void) | undefined
  let time = 0
  const scene = createScene({
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    ...noResources,
    connectInput: interaction => ({ ...focusInput(interaction), pointer: { reconcile: noop, dispose: noop } }),
    theme: signal(lightTheme),
    onError(error) { throw error },
  })
  scene.update(view)
  const frame = () => {
    const callback = pending
    pending = undefined
    callback?.(time += 16)
  }
  frame()
  return { frame, dispose: () => scene.dispose() }
}

test("detectSystemLocale returns a non-empty BCP 47 tag and localeDirection detects LTR and RTL", () => {
  expect(detectSystemLocale().length).toBeGreaterThan(0)
  expect(localeDirection("en")).toBe("ltr")
  expect(localeDirection("zh-CN")).toBe("ltr")
  expect(localeDirection("ja-JP")).toBe("ltr")
  expect(localeDirection("ar")).toBe("rtl")
  expect(localeDirection("ar-EG")).toBe("rtl")
  expect(localeDirection("he-IL")).toBe("rtl")
  expect(localeDirection("fa")).toBe("rtl")
  expect(localeDirection("ur-PK")).toBe("rtl")
  expect(localeDirection("")).toBe("ltr")
})

test("resolveLocaleInfo caches normalized locale descriptors", () => {
  const a = resolveLocaleInfo("  zh-CN ")
  const b = resolveLocaleInfo("zh-CN")
  expect(a).toBe(b)
  expect(a).toEqual({ locale: "zh-CN", direction: "ltr" })
  expect(resolveLocaleInfo("ar-SA")).toEqual({ locale: "ar-SA", direction: "rtl" })
  expect(resolveLocaleInfo("   ")).toEqual({ locale: "en", direction: "ltr" })
})

test("matchLocale resolves dictionaries and supported lists with BCP 47 fallback and Chinese aliases", () => {
  const dict = { en: "EN", "zh-CN": "ZH_CN", "zh-TW": "ZH_TW", ja: "JA" }
  expect(matchLocale("ja-JP", dict, "EN")).toBe("JA")
  expect(matchLocale("ZH_cn", dict, "EN")).toBe("ZH_CN")
  expect(matchLocale("zh-Hans-SG", dict, "EN")).toBe("ZH_CN")
  expect(matchLocale("zh-Hant-HK", dict, "EN")).toBe("ZH_TW")
  expect(matchLocale("en-GB", dict, "EN")).toBe("EN")
  expect(matchLocale("fr-FR", dict, "EN")).toBe("EN")

  const supported = ["en", "zh-CN", "ja"] as const
  expect(matchLocale("zh-Hans", supported, "en")).toBe("zh-CN")
  expect(matchLocale("ja-JP", supported, "en")).toBe("ja")
  expect(matchLocale("de-DE", supported, "en")).toBe("en")
})

test("createLocale normalizes tags and notifies observers only when the value changes", () => {
  const locale = createLocale(" en ")
  const seen: string[] = []
  const stop = observe(() => { seen.push(locale.get()) })
  locale.set("en")
  locale.set("zh-CN")
  locale.set("  zh-CN  ")
  locale.set("ja")
  stop()
  expect(seen).toEqual(["en", "zh-CN", "ja"])
})

test("useLocale updates reactively on locale changes and respects nested LocaleContext providers", () => {
  const root = createLocale("en")
  const nested = createLocale("ar-EG")
  const rootSeen: string[] = []
  const nestedSeen: string[] = []
  let setups = 0

  function Probe(props: { sink: string[] }) {
    setups++
    const info = useLocale()
    createRenderEffect(() => { props.sink.push(`${info().locale}:${info().direction}`) })
    return Rect({ grow: 1 })
  }

  const scene = fixture(() => LocaleContext.Provider({
    value: root,
    get children() {
      return [
        createComponent(Probe, { sink: rootSeen }),
        LocaleContext.Provider({ value: nested, get children() { return createComponent(Probe, { sink: nestedSeen }) } }),
      ]
    },
  }))
  root.set("zh-CN")
  scene.frame()
  nested.set("ja")
  scene.frame()
  scene.dispose()

  expect(setups).toBe(2)
  expect(rootSeen).toEqual(["en:ltr", "zh-CN:ltr"])
  expect(nestedSeen).toEqual(["ar-EG:rtl", "ja:ltr"])
})
