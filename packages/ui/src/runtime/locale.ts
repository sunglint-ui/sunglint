import type { ResolvedDirection } from "../text/bidi"
import { createContext, useContext } from "./context"
import { createMemo, signal, type Accessor, type ReadonlySignal, type Signal } from "./reactive"

export interface LocaleInfo {
  /** Active BCP 47 language tag (for example `"en"`, `"zh-CN"`, `"ja"`). */
  readonly locale: string
  /** Primary writing direction derived from `locale`. */
  readonly direction: ResolvedDirection
}

const rtlLanguages = new Set([
  "ar", "arc", "dv", "fa", "ha", "he", "iw", "khw", "ks", "ku", "ps", "sd", "ug", "ur", "yi",
])

/** Detect the host runtime's preferred BCP 47 locale tag, falling back to `"en"`. */
export function detectSystemLocale(): string {
  const nav = (globalThis as { navigator?: { languages?: readonly string[]; language?: string } }).navigator
  const browser = nav?.languages?.[0] ?? nav?.language
  if (typeof browser === "string" && browser.trim()) return browser.trim()
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().locale
    if (resolved) return resolved
  } catch {
    // Fall back to English when Intl cannot resolve a system locale.
  }
  return "en"
}

/** Determine `"ltr"` or `"rtl"` for a BCP 47 locale tag. */
export function localeDirection(locale: string): ResolvedDirection {
  const trimmed = locale.trim()
  if (!trimmed) return "ltr"
  try {
    const parsed = new Intl.Locale(trimmed) as Intl.Locale & {
      getTextInfo?(): { direction?: string }
      textInfo?: { direction?: string }
    }
    const dir = parsed.getTextInfo?.().direction ?? parsed.textInfo?.direction
    if (dir === "rtl" || dir === "ltr") return dir
    if (rtlLanguages.has(parsed.language.toLowerCase())) return "rtl"
    return "ltr"
  } catch {
    const primary = trimmed.split(/[-_]/, 1)[0]?.toLowerCase() ?? ""
    return rtlLanguages.has(primary) ? "rtl" : "ltr"
  }
}

const infoCache = new Map<string, LocaleInfo>()

/** Return a cached `LocaleInfo` object for a BCP 47 tag. */
export function resolveLocaleInfo(locale: string): LocaleInfo {
  const normalized = locale.trim() || "en"
  let info = infoCache.get(normalized)
  if (!info) {
    info = Object.freeze({ locale: normalized, direction: localeDirection(normalized) })
    infoCache.set(normalized, info)
    if (infoCache.size > 64) infoCache.delete(infoCache.keys().next().value!)
  }
  return info
}

/**
 * Look up a value in a locale-keyed dictionary (or match against a list of supported BCP 47 locale tags) using BCP 47
 * prefix fallback (for example `"zh-Hans-CN"` -> `"zh-Hans"` -> `"zh"`), matching case-insensitively and returning
 * `fallback` when no entry matches.
 */
export function matchLocale<T>(locale: string, entries: Readonly<Record<string, T>>, fallback: T): T
export function matchLocale<L extends string>(locale: string, supported: readonly L[], fallback: L): L
export function matchLocale<T>(locale: string, entries: Readonly<Record<string, T>> | readonly T[], fallback: T): T {
  const normalized = locale.trim().replaceAll("_", "-")
  if (!normalized) return fallback
  const byLower = new Map<string, T>()
  if (Array.isArray(entries)) {
    for (const tag of entries as readonly string[]) byLower.set(tag.toLowerCase().replaceAll("_", "-"), tag as unknown as T)
  } else {
    const record = entries as Readonly<Record<string, T>>
    for (const key of Object.keys(record)) byLower.set(key.toLowerCase().replaceAll("_", "-"), record[key]!)
  }
  const parts = normalized.toLowerCase().split("-")
  for (let len = parts.length; len >= 1; len--) {
    const candidate = parts.slice(0, len).join("-")
    const hit = byLower.get(candidate)
    if (hit !== undefined) return hit
  }
  // Map common Chinese script/region aliases (e.g. zh-Hans -> zh-CN, zh-Hant -> zh-TW) when exact entry is absent.
  if (parts[0] === "zh") {
    const hasTraditional = parts.includes("hant") || parts.includes("tw") || parts.includes("hk") || parts.includes("mo")
    const alias = byLower.get(hasTraditional ? "zh-tw" : "zh-cn") ?? byLower.get("zh")
    if (alias !== undefined) return alias
  }
  return fallback
}

/** Create a reactive locale signal initialized to `initial` (defaults to the detected system locale). */
export function createLocale(initial: string = detectSystemLocale()): Signal<string> {
  const value = signal(initial.trim() || "en")
  return {
    get: () => value.get(),
    set(next: string) {
      const normalized = next.trim() || "en"
      if (value.get() !== normalized) value.set(normalized)
    },
  }
}

const defaultLocaleSignal: ReadonlySignal<string> = { get: detectSystemLocale }

/** Renderers and apps provide the active BCP 47 locale tag here. Views read it with `useLocale()`. */
export const LocaleContext = createContext<ReadonlySignal<string>>(defaultLocaleSignal)

/** Read the active locale and writing direction. The accessor updates when the locale changes. */
export function useLocale(): Accessor<LocaleInfo> {
  return createMemo(() => resolveLocaleInfo(useContext(LocaleContext).get()), undefined, {
    equals: (a, b) => a.locale === b.locale,
  })
}
